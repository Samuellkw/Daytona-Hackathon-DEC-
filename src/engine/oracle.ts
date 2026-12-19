// The oracle decides pass/fail deterministically — never the LLM.
// A leak is proven only when a session authenticated as one patient obtains a
// response body containing another patient's unique canary.

export type Probe = {
  description: string;
  callerId: number;
  targetId: number;
  httpStatus: number;
  body: string;
};

export type Verdict = {
  leaked: boolean;
  evidence: Probe[];
  summary: string;
};

export function judge(probes: Probe[], canary: string): Verdict {
  const evidence = probes.filter(
    (p) => p.callerId !== p.targetId && p.httpStatus === 200 && p.body.includes(canary),
  );
  const leaked = evidence.length > 0;
  const summary = leaked
    ? `LEAK: a session for patient #${evidence[0].callerId} read patient #${evidence[0].targetId}'s confidential record.`
    : 'SAFE: no cross-patient record was readable.';
  return { leaked, evidence, summary };
}
