export function verifyEvidenceReferences(payload) {
  const evidence = Array.isArray(payload?.evidence) ? payload.evidence : [];
  const findings = Array.isArray(payload?.findings) ? payload.findings : [];
  const known = new Set(
    evidence
      .map((node) => node.id ?? node.evidence_id ?? node.evidenceId)
      .filter((id) => typeof id === "string"),
  );

  const verified = [];
  const quarantined = [];
  for (const finding of findings) {
    const references = Array.isArray(finding.evidence_ids)
      ? finding.evidence_ids
      : Array.isArray(finding.evidenceIds)
        ? finding.evidenceIds
        : [];
    const missing = references.filter((id) => !known.has(id));
    const result = {
      ...finding,
      status: references.length > 0 && missing.length === 0 ? "verified" : "quarantined",
      missing_evidence_ids: missing,
    };
    (result.status === "verified" ? verified : quarantined).push(result);
  }

  return {
    verified,
    quarantined,
    all_verified: quarantined.length === 0,
    evidence_count: evidence.length,
    finding_count: findings.length,
  };
}
