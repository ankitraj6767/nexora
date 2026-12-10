from pathlib import Path
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(os.environ.get("DRILL_FIXTURE_SCRIPT", Path(__file__).with_name("restore-drill.sh"))).resolve()

AWS = """#!/usr/bin/env python3
import os, sys
from pathlib import Path
action = sys.argv[2]
with open(os.environ['DRILL_TRACE'], 'a') as f: f.write(action + '\\n')
case = os.environ['DRILL_CASE']
if action == 'get-caller-identity':
    sys.exit(1 if case == 'dry' else 0)
if action == 'describe-db-instances':
    if '.DBInstanceStatus' in ' '.join(sys.argv):
        print('failed' if case == 'failed-restore' else 'available')
    elif '.Endpoint' in ' '.join(sys.argv):
        print('{"Address":"fixture.invalid","Port":5432}')
    else:
        print('{"DBInstances":[{"DBSubnetGroup":{"DBSubnetGroupName":"fixture"},"DBParameterGroups":[{"DBParameterGroupName":"fixture"}],"VpcSecurityGroups":[{"VpcSecurityGroupId":"fixture"}],"DBInstanceClass":"fixture","LatestRestorableTime":"2020-01-02T00:00:00Z"}]}')
elif action == 'describe-db-snapshots':
    print('{"DBSnapshotIdentifier":"fixture","SnapshotCreateTime":"2020-01-01T00:00:00Z"}')
elif action == 'delete-db-instance':
    assert '--skip-final-snapshot' in sys.argv and '--delete-automated-backups' in sys.argv
    assert any(a.startswith('fixture-drill-') for a in sys.argv)
    assert not Path(os.environ['DRILL_REPORT']).exists(), 'premature result'
    sys.exit(42 if case == 'failed-delete' else 0)
elif action == 'restore-db-instance-from-db-snapshot':
    assert '--db-instance-identifier' in sys.argv and '--target-db-instance-identifier' not in sys.argv
    sys.exit(43 if case == 'rejected-restore' else 0)
elif action == 'restore-db-instance-to-point-in-time':
    assert '--db-instance-identifier' not in sys.argv and '--db-snapshot-identifier' not in sys.argv
    source = sys.argv[sys.argv.index('--source-db-instance-identifier') + 1]
    target = sys.argv[sys.argv.index('--target-db-instance-identifier') + 1]
    assert source == 'fixture' and target.startswith('fixture-drill-') and source != target
    if case == 'pitr-explicit':
        assert '--use-latest-restorable-time' not in sys.argv
        assert sys.argv[sys.argv.index('--restore-time') + 1] == '2020-01-01T00:00:00Z'
    else:
        assert '--use-latest-restorable-time' in sys.argv and '--restore-time' not in sys.argv
else:
    raise AssertionError(action)
"""
DATE = r"""#!/usr/bin/env python3
import os, sys
from pathlib import Path
key = sys.argv[-1]
if key == '+%s':
    path = Path(os.environ['DRILL_CLOCK'])
    index = int(path.read_text()) if path.exists() else 0
    print([1800000000, 1800000005, 1800000012, 1800000025, 1800000030, 1800000037][index])
    path.write_text(str(index + 1))
elif key == '+%Y%m%d%H%M':
    print('202701150800')
elif key == '+%Y-%m-%dT%H:%M:%SZ':
    print('2027-01-15T08:00:00Z')
elif key == '+%H:%M:%S':
    print('08:00:00')
else:
    raise AssertionError(key)
"""

PSQL = r"""#!/usr/bin/env python3
import os, sys
from pathlib import Path
assert 'host=fixture.invalid' in sys.argv[1] and 'sslmode=require' in sys.argv[1]
assert os.environ['PGUSER'] == 'fixture' and os.environ['PGPASSWORD'] == 'fixture'
with open(os.environ['DRILL_TRACE'], 'a') as f:
    f.write('psql\n')
if 'SELECT count(*) FROM' in sys.argv[-1]:
    print('3')
elif 'SELECT max(version)' in sys.argv[-1]:
    print('101')
else:
    raise AssertionError(sys.argv[-1])
"""
TOOLS = {"bash": shutil.which("bash"), "date": shutil.which("date"),
         "jq": shutil.which("jq"), "python3": shutil.which("python3")}

class RestoreLifecycle(unittest.TestCase):
    def run_case(self, case, *flags, source='fixture', exact_clock=False, check_sql=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name, command in TOOLS.items():
                (root / name).symlink_to(command)
            aws = root / 'aws'
            aws.write_text(AWS)
            aws.chmod(0o700)
            if exact_clock:
                (root / 'date').unlink()
                (root / 'date').write_text(DATE)
                (root / 'date').chmod(0o700)
            if check_sql:
                (root / 'psql').write_text(PSQL)
                (root / 'psql').chmod(0o700)
            sql_flags = [] if check_sql else ['--skip-sql']
            report = root / 'report.json'
            trace = root / 'trace'
            proc = subprocess.run([TOOLS['bash'], str(SCRIPT), '--source-instance',
                                   source, *sql_flags, '--report', str(report), *flags],
                env={'PATH': tmp, 'DRILL_CASE': case, 'DRILL_TRACE': str(trace),
                     'DRILL_REPORT': str(report), 'DRILL_CLOCK': str(root / 'clock'), 'LC_ALL': 'C',
                     'PGUSER': 'fixture', 'PGPASSWORD': 'fixture'},
                capture_output=True, text=True, timeout=10)
            return proc, trace.read_text().splitlines() if trace.exists() else [], json.loads(report.read_text()) if report.exists() else None

    def test_delete_request_precedes_report(self):
        p, trace, r = self.run_case('normal', '--execute')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(trace.count('delete-db-instance'), 1)
        self.assertTrue(r['executed'])
        self.assertEqual(r['recoveryPoint'], '2020-01-01T00:00:00Z')
        self.assertIsNone(r['achievedRpoSeconds'])
        self.assertGreater(r['selectedPointAgeSeconds'], 0)
        self.assertGreaterEqual(r['restoreSeconds'], r['restoreRequestSeconds'])
        self.assertIsNone(r['databaseChecksSeconds'])
        self.assertIsNone(r.get('observedLatestRestorableTime'))
        self.assertIn('deletion itself may be pending', p.stdout)

    def test_unconfirmed_delete_fails_without_success_or_retry(self):
        p, trace, r = self.run_case('failed-delete', '--execute')
        self.assertEqual(p.returncode, 1, p.stdout)
        self.assertIn('deletion of fixture-drill-', p.stderr)
        self.assertEqual(trace.count('delete-db-instance'), 1)
        self.assertIsNone(r)

    def test_early_failure_still_attempts_cleanup(self):
        p, trace, r = self.run_case('failed-restore', '--execute')
        self.assertEqual(p.returncode, 1, p.stdout)
        self.assertEqual(trace.count('delete-db-instance'), 1)
        self.assertIsNone(r)

    def test_rejected_restore_does_not_request_deletion(self):
        p, trace, r = self.run_case('rejected-restore', '--execute')
        self.assertNotEqual(p.returncode, 0)
        self.assertNotIn('delete-db-instance', trace)
        self.assertIsNone(r)

    def test_explicit_keep(self):
        p, trace, r = self.run_case('normal', '--execute', '--keep')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn('delete-db-instance', trace)
        self.assertIn('--keep: leaving', p.stdout)
        self.assertTrue(r['executed'])

    def test_dry_run_never_mutates(self):
        p, trace, r = self.run_case('dry')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(trace, ['get-caller-identity'])
        self.assertFalse(r['executed'])

    def test_long_source_keeps_the_drill_id_separate(self):
        source = 'x' * 30 + '-' + 'y' * 32
        target_ids = []
        for _ in range(2):
            proc, trace, result = self.run_case('dry', source=source)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(trace, ['get-caller-identity'])
            self.assertFalse(result['executed'])
            found = re.search(r'restoring into ([A-Za-z0-9-]+)', proc.stdout)
            self.assertIsNotNone(found, proc.stdout)
            target = found.group(1)
            self.assertNotEqual(target, source)
            self.assertLessEqual(len(target), 63)
            self.assertNotIn('--', target)
            self.assertRegex(target, r'^x{30}-drill-[0-9]{12}-[0-9a-f]{12}$')
            target_ids.append(target)
        self.assertNotEqual(*target_ids)

    def test_pitr_uses_separate_source_and_target_flags(self):
        for case, flags in [
            ('pitr-latest', ('--mode', 'pitr')),
            ('pitr-explicit', ('--restore-time', '2020-01-01T00:00:00Z')),
        ]:
            with self.subTest(case=case):
                proc, trace, result = self.run_case(case, '--execute', *flags)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertEqual(trace, ['get-caller-identity', 'describe-db-instances',
                    'restore-db-instance-to-point-in-time', 'describe-db-instances',
                    'describe-db-instances', 'delete-db-instance'])
                self.assertTrue(result['executed'])

    def test_latest_pitr_reports_observation_not_achieved_rpo(self):
        proc, trace, report = self.run_case('pitr-latest', '--execute', '--mode', 'pitr')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(trace.count('restore-db-instance-to-point-in-time'), 1)
        self.assertIsNone(report['achievedRpoSeconds'])
        self.assertEqual(report['recoveryPoint'], '')
        self.assertIsNone(report['selectedPointAgeSeconds'])
        self.assertEqual(report['observedLatestRestorableTime'], '2020-01-02T00:00:00Z')
        self.assertIn("RDS chooses the actual recovery time", proc.stdout)

    def test_resolved_dry_run_does_not_claim_achieved_rpo(self):
        proc, trace, report = self.run_case('normal')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn('describe-db-snapshots', trace)
        self.assertNotIn('restore-db-instance-from-db-snapshot', trace)
        self.assertEqual(report['recoveryPoint'], '2020-01-01T00:00:00Z')
        self.assertIsNone(report['achievedRpoSeconds'])
        self.assertIsNone(report['restoreSeconds'])
        self.assertIsNone(report['restoreRequestSeconds'])
        self.assertIsNone(report['databaseChecksSeconds'])
        self.assertIn('not measured (dry run)', proc.stdout)

    def test_explicit_pitr_records_point_age_without_claiming_rpo(self):
        proc, _, report = self.run_case('pitr-explicit', '--execute', '--restore-time', '2020-01-01T00:00:00Z')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(report['recoveryPoint'], '2020-01-01T00:00:00Z')
        self.assertIsNone(report['achievedRpoSeconds'])
        self.assertGreater(report['selectedPointAgeSeconds'], 0)
        self.assertIsNone(report.get('observedLatestRestorableTime'))

    def test_real_entrypoint_times_restore_request_readiness_and_sql_separately(self):
        proc, trace, report = self.run_case('normal', '--execute', exact_clock=True, check_sql=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(trace.count('psql'), 5)
        self.assertEqual(trace[-1], 'delete-db-instance')
        self.assertEqual(report['restoreRequestSeconds'], 7)
        self.assertEqual(report['restoreSeconds'], 20)
        self.assertEqual(report['databaseChecksSeconds'], 7)
        self.assertEqual(report['rowCounts']['identity_user'], 3)
        self.assertIsNone(report['achievedRpoSeconds'])

    def test_invalid_instance_identifier_stops_before_any_cloud_call(self):
        for source in ['1fixture', 'a--b', 'a-b-', 'x' * 64, 'a b', 'aé']:
            with self.subTest(source=source):
                proc, trace, result = self.run_case('dry', source=source)
                self.assertNotEqual(proc.returncode, 0)
                self.assertIn('valid RDS instance identifier', proc.stderr)
                self.assertEqual(trace, [])
                self.assertIsNone(result)

    def test_invalid_timeout_fails_before_any_cloud_call(self):
        for args in [
            ('--timeout',), ('--timeout', '0'), ('--timeout', '0000'),
            ('--timeout', '1441'), ('--timeout', '999999999999999999999'),
            ('--timeout', '-4'), ('--timeout', '8.5'), ('--timeout', '--keep'),
        ]:
            with self.subTest(args=args):
                p, trace, r = self.run_case('normal', '--execute', *args)
                self.assertEqual(p.returncode, 2, p.stderr)
                self.assertIn('--timeout must', p.stderr)
                self.assertEqual(trace, [])
                self.assertIsNone(r)

    def test_leading_zero_timeout_is_decimal_in_real_entrypoint(self):
        p, trace, r = self.run_case('normal', '--execute', '--timeout', '0008')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stderr, '')
        self.assertEqual(trace.count('restore-db-instance-from-db-snapshot'), 1)
        self.assertEqual(trace.count('delete-db-instance'), 1)
        self.assertTrue(r['executed'])

    def test_maximum_decimal_timeout_is_allowed_in_dry_run(self):
        p, trace, r = self.run_case('dry', '--timeout', '1440')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('timeout 1440 min', p.stdout)
        self.assertEqual(trace, ['get-caller-identity'])
        self.assertFalse(r['executed'])

if __name__ == '__main__':
    unittest.main()
