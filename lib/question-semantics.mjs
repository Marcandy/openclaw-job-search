export function isConsentQuestion(q) {
  if (q.kind === 'consent') return true;
  const label = String(q.label ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  // A technical narrative about consent is not consent by the applicant.
  // Never soften a direct legal/permission request, even inside a long prompt.
  if (
    /\b(?:do you|I)\s+(?:hereby\s+)?(?:agree|consent|authorize|acknowledge|certify|attest)\b|\b(?:by submitting|you agree|consent to|agree to|terms and conditions|arbitration|background check)\b/i.test(
      label,
    )
  )
    return true;
  if (
    ['text', 'textarea'].includes(q.type) &&
    /^(?:describe|explain|tell us|for the following)/i.test(label)
  )
    return false;
  return /consent|background check|recording|arbitration|agree to|terms and conditions|privacy policy|certify|attest|acknowledge/i.test(
    label,
  );
}

// A posting can contain instructions that are absent on the application tab.
export function prohibitsApplicationAI(text) {
  const normalized = String(text ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ');
  // A description of the employer's hiring process is not an applicant restriction.
  if (
    /\bno (?:generative )?(?:AI\b|ChatGPT\b|artificial intelligence)(?! (?:experience|knowledge|background) (?:is )?(?:needed|required))|\b(?:use of )?(?:generative )?(?:AI\b|ChatGPT\b|artificial intelligence)(?: tools?)? (?:is |are )?(?:prohibited|forbidden|not (?:permitted|allowed))\b/i.test(
      normalized,
    )
  )
    return true;
  return /(?<!\bwe )\b(?:do not|don't|must not|cannot|please avoid)\s+(?:use|using)\s+(?:any\s+)?(?:generative\s+)?(?:AI\b|ChatGPT\b|artificial intelligence)|\b(?:AI|ChatGPT)[- ](?:generated|assisted) (?:answers|responses|applications|submissions|cover letters).{0,50}\b(?:prohibited|not (?:allowed|accepted|permitted)|disqualified)|\b(?:answers?|responses?|applications?|cover letters?)\b[^.!?]{0,80}\bwithout (?:using )?(?:generative )?(?:AI\b|ChatGPT\b)/i.test(
    normalized,
  );
}
