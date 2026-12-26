/** Native PhoneService returns this deliberately uniform acknowledgement for known and unknown numbers. */
export function confirmedPhoneSignInRequest(
  value: unknown,
): { notice: string; validFor: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const receipt = value as Record<string, unknown>;
  const duration = receipt.validFor;
  const notice = receipt.notice;
  if (
    typeof duration !== 'string' ||
    !/^PT(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?$/.test(duration) ||
    !/[1-9]/.test(duration) ||
    typeof notice !== 'string' ||
    !/^If that number is on a [^\r\n]{1,100} account, we've texted it a sign-in code\.$/.test(
      notice,
    )
  )
    return null;
  return { notice, validFor: duration };
}
