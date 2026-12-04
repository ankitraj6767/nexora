from pathlib import Path
import json
import os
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
        print('{"DBInstances":[{"DBSubnetGroup":{"DBSubnetGroupName":"fixture"},"DBParameterGroups":[{"DBParameterGroupName":"fixture"}],"VpcSecurityGroups":[{"VpcSecurityGroupId":"fixture"}],"DBInstanceClass":"fixture"}]}')
elif action == 'describe-db-snapshots':
    print('{"DBSnapshotIdentifier":"fixture","SnapshotCreateTime":"2020-01-01T00:00:00Z"}')
elif action == 'delete-db-instance':
    assert '--skip-final-snapshot' in sys.argv and '--delete-automated-backups' in sys.argv
    assert any(a.startswith('fixture-drill-') for a in sys.argv)
    assert not Path(os.environ['DRILL_REPORT']).exists(), 'premature result'
    sys.exit(42 if case == 'failed-delete' else 0)
elif action == 'restore-db-instance-from-db-snapshot':
    sys.exit(43 if case == 'rejected-restore' else 0)
"""
TOOLS = {"bash": shutil.which("bash"), "date": shutil.which("date"),
         "jq": shutil.which("jq"), "python3": shutil.which("python3")}

class RestoreLifecycle(unittest.TestCase):
    def run_case(self, case, *flags):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name, command in TOOLS.items():
                (root / name).symlink_to(command)
            aws = root / 'aws'
            aws.write_text(AWS)
            aws.chmod(0o700)
            report = root / 'report.json'
            trace = root / 'trace'
            proc = subprocess.run([TOOLS['bash'], str(SCRIPT), '--source-instance',
                                   'fixture', '--skip-sql', '--report', str(report), *flags],
                env={'PATH': tmp, 'DRILL_CASE': case, 'DRILL_TRACE': str(trace),
                     'DRILL_REPORT': str(report), 'LC_ALL': 'C'},
                capture_output=True, text=True, timeout=10)
            return proc, trace.read_text().splitlines() if trace.exists() else [], json.loads(report.read_text()) if report.exists() else None

    def test_delete_request_precedes_report(self):
        p, trace, r = self.run_case('normal', '--execute')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(trace.count('delete-db-instance'), 1)
        self.assertTrue(r['executed'])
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
