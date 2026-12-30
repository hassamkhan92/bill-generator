"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { HelpdeskCaseDto } from "../shared/helpdesk-types.js";
import type { QuestionId } from "../core/prompts/answer-prompts.js";

type ApiFailure = { error?: string; missingBillIds?: string[] };

async function readResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & ApiFailure;
  if (!response.ok) {
    const message = body.error ?? `Request failed (${response.status}).`;
    const missing = body.missingBillIds?.length
      ? ` Missing bills: ${body.missingBillIds.join(", ")}.`
      : "";
    throw new Error(`${message}${missing}`);
  }
  return body;
}

function money(value: number | null): string {
  if (value === null) return "Not shown";
  return `PKR ${value.toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
}

function number(value: number | null, unit = ""): string {
  return value === null ? "Not shown" : `${value.toLocaleString()}${unit ? ` ${unit}` : ""}`;
}

function statusClass(status: string): string {
  if (status === "Match" || status === "Ready") return "status-good";
  if (status === "Doesn't match" || status === "Needs review") return "status-bad";
  return "status-neutral";
}

export default function HelpdeskPage() {
  const [cases, setCases] = useState<HelpdeskCaseDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [notice, setNotice] = useState("");
  const [customQuestion, setCustomQuestion] = useState("");
  const [customAnswer, setCustomAnswer] = useState("");
  const [draftReply, setDraftReply] = useState("");
  const [draftLanguage, setDraftLanguage] = useState<"en" | "ur">("en");
  const [draftQuestionId, setDraftQuestionId] = useState<QuestionId | null>(null);
  const [draftGeneratedWithGemini, setDraftGeneratedWithGemini] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const selectedCase = useMemo(
    () => cases.find((item) => item.id === selectedId) ?? null,
    [cases, selectedId],
  );

  useEffect(() => {
    let active = true;
    fetch("/api/cases", { cache: "no-store" })
      .then((response) => readResponse<{ cases: HelpdeskCaseDto[] }>(response))
      .then(({ cases: loaded }) => {
        if (active) {
          setCases(loaded);
          setSelectedId(loaded[0]?.id ?? null);
        }
      })
      .catch((error: unknown) => {
        if (active) setNotice(error instanceof Error ? error.message : "Could not load the case queue.");
      })
      .finally(() => {
        if (active) setLoadingQueue(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function resetCaseTools() {
    setCustomQuestion("");
    setCustomAnswer("");
    setDraftReply("");
    setDraftQuestionId(null);
    setDraftGeneratedWithGemini(false);
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    if (!file) {
      setNotice("Choose a bill image to process.");
      return;
    }
    setUploading(true);
    setUploadName(file.name);
    setNotice("");
    const form = new FormData();
    form.set("file", file);
    try {
      const response = await fetch("/api/cases", { method: "POST", body: form });
      const { case: created } = await readResponse<{ case: HelpdeskCaseDto }>(response);
      setCases((current) => [created, ...current]);
      setSelectedId(created.id);
      resetCaseTools();
      if (fileInput.current) fileInput.current.value = "";
      setNotice(
        created.answerWarning
          ? `Bill processed. ${created.answerWarning}`
          : `Bill processed and added to the review queue.`,
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Bill processing failed.");
    } finally {
      setUploading(false);
      setUploadName("");
    }
  }

  async function removeCase(id: string) {
    try {
      const response = await fetch(`/api/cases/${id}`, { method: "DELETE" });
      if (!response.ok) await readResponse(response);
      setCases((current) => current.filter((item) => item.id !== id));
      if (selectedId === id) {
        const next = cases.find((item) => item.id !== id);
        setSelectedId(next?.id ?? null);
        resetCaseTools();
      }
      setNotice("Case removed from this server session.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not remove the case.");
    }
  }

  async function askCustomQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedCase) return;
    setBusyAction("ask");
    setNotice("");
    try {
      const response = await fetch(`/api/cases/${selectedCase.id}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: customQuestion }),
      });
      const result = await readResponse<{ answer: string; piiBlocked: boolean }>(response);
      setCustomAnswer(result.answer);
      setNotice(result.piiBlocked ? "The answer was blocked by the privacy guard." : "");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not answer that question.");
    } finally {
      setBusyAction("");
    }
  }

  async function createDraft(questionId: QuestionId) {
    if (!selectedCase) return;
    setBusyAction(`draft-${questionId}`);
    setDraftQuestionId(questionId);
    setDraftGeneratedWithGemini(false);
    setDraftReply("");
    setNotice("");
    try {
      const response = await fetch(`/api/cases/${selectedCase.id}/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questionId, language: draftLanguage }),
      });
      const result = await readResponse<{ reply: string; piiBlocked: boolean }>(response);
      setDraftReply(result.reply);
      setDraftGeneratedWithGemini(!result.piiBlocked);
      if (result.piiBlocked) setNotice("The draft was blocked by the privacy guard.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not generate the draft reply.");
    } finally {
      setBusyAction("");
    }
  }

  async function generateTypedDraft() {
    if (!selectedCase || !draftReply.trim()) return;
    const sourceText = draftReply.trim();
    setBusyAction("draft-text");
    setDraftGeneratedWithGemini(false);
    setNotice("");
    try {
      const response = await fetch(`/api/cases/${selectedCase.id}/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftText: sourceText, language: draftLanguage }),
      });
      const result = await readResponse<{ reply: string; piiBlocked: boolean }>(response);
      setDraftReply(result.reply);
      setDraftGeneratedWithGemini(!result.piiBlocked);
      if (result.piiBlocked) setNotice("The draft was blocked by the privacy guard.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not generate the draft reply.");
    } finally {
      setBusyAction("");
    }
  }

  async function generateCsvs() {
    setBusyAction("csv");
    setNotice("");
    try {
      const response = await fetch("/api/generate-csv", { method: "POST" });
      const result = await readResponse<{ files: string[] }>(response);
      setNotice(`Validated CSVs saved: ${result.files.join(" and ")}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "CSV generation failed.");
    } finally {
      setBusyAction("");
    }
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(draftReply);
      setNotice("Draft copied to clipboard.");
    } catch {
      setNotice("Clipboard access was unavailable. Select and copy the draft manually.");
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">B</div>
          <div>
            <p className="eyebrow">10 Pearls · Bill Helpdesk</p>
            <h1>Electricity bill review</h1>
          </div>
        </div>
        <div className="top-actions">
          <span className="privacy-chip">Gemini Free Tier · server-side</span>
          <button className="button button-secondary" onClick={generateCsvs} disabled={busyAction === "csv"}>
            {busyAction === "csv" ? "Preparing CSVs…" : "Generate challenge CSVs"}
          </button>
        </div>
      </header>

      <div className="notice-area" aria-live="polite">
        {notice && <div className="notice">{notice}</div>}
      </div>

      <div className="workspace">
        <aside className="queue-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Workspace</p>
              <h2>Case queue <span className="count-pill">{cases.length}</span></h2>
            </div>
          </div>

          <form className="upload-card" onSubmit={handleUpload}>
            <div className="upload-icon" aria-hidden="true">↑</div>
            <h3>Add a bill image</h3>
            <p>PNG or JPEG, up to 15 MB. The original stays in this server session.</p>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg" aria-label="Select bill image" />
            <button className="button button-primary full-width" type="submit" disabled={uploading}>
              {uploading ? "Processing bill…" : "Upload and analyze"}
            </button>
            {uploading && <p className="processing-line" role="status">Gemini extraction and deterministic checks are running for {uploadName}.</p>}
          </form>

          <div className="privacy-note">
            Upload challenge-provided bills only. Do not send real customer bills or unnecessary personal information to Gemini.
          </div>

          <div className="queue-list" aria-label="Processed cases">
            {loadingQueue && <p className="empty-note">Loading cases…</p>}
            {!loadingQueue && cases.length === 0 && (
              <p className="empty-note">Processed bills will appear here for review.</p>
            )}
            {cases.map((item) => (
              <div className={`queue-item ${selectedId === item.id ? "queue-item-active" : ""}`} key={item.id}>
                <button className="queue-select" onClick={() => { setSelectedId(item.id); resetCaseTools(); }}>
                  <span className="queue-provider">{item.level1.provider} <span>·</span> {item.level1.bill_month ?? "Month unknown"}</span>
                  <span className="queue-filename">{item.filename}</span>
                  <span className={`status-pill ${statusClass(item.validation.caseStatus)}`}>{item.validation.caseStatus}</span>
                </button>
                <button className="icon-button remove-case" onClick={() => removeCase(item.id)} aria-label={`Remove ${item.filename}`} title="Remove case">×</button>
              </div>
            ))}
          </div>
          <p className="session-note">Queue is held in server memory and clears when the server restarts.</p>
        </aside>

        <section className="case-workspace" aria-label="Selected bill review">
          {!selectedCase ? (
            <div className="welcome-card">
              <div className="welcome-graphic" aria-hidden="true">01</div>
              <p className="eyebrow">Review with confidence</p>
              <h2>Start with a bill image</h2>
              <p>Upload a challenge bill to extract printed fields, run the four official checks, and prepare grounded answers for staff review.</p>
              <div className="welcome-steps">
                <span><b>1</b> Extract visible bill data</span>
                <span><b>2</b> Review deterministic checks</span>
                <span><b>3</b> Use grounded Q&amp;A and reply drafts</span>
              </div>
            </div>
          ) : (
            <>
              <div className="case-heading">
                <div>
                  <p className="eyebrow">Selected case · {selectedCase.billId}</p>
                  <h2>{selectedCase.level1.provider} electricity bill</h2>
                  <p className="muted">{selectedCase.filename} · {selectedCase.level1.bill_month ?? "Bill month not identified"}</p>
                </div>
                <span className={`status-pill large-status ${statusClass(selectedCase.validation.caseStatus)}`}>
                  {selectedCase.validation.caseStatus}
                </span>
              </div>

              {selectedCase.answerWarning && <div className="warning-banner">{selectedCase.answerWarning}</div>}
              {selectedCase.piiWarningCount > 0 && (
                <div className="warning-banner">Privacy review flagged {selectedCase.piiWarningCount} possible identifier(s). Verify extracted text before sharing.</div>
              )}

              <div className="overview-grid">
                <section className="surface image-panel">
                  <div className="section-title">
                    <div><p className="eyebrow">Source document</p><h3>Bill image</h3></div>
                    <span className="small-tag">{selectedCase.mimeType}</span>
                  </div>
                  <div className="image-frame">
                    <img src={`/api/cases/${selectedCase.id}/image`} alt={`Uploaded bill ${selectedCase.filename}`} />
                  </div>
                  <p className="caption">Use the printed bill as the source of truth. Extraction and calculations are review aids.</p>
                </section>

                <section className="surface extracted-panel">
                  <div className="section-title">
                    <div><p className="eyebrow">Verified extraction</p><h3>Bill details</h3></div>
                    <span className="small-tag">Level 1</span>
                  </div>
                  <div className="field-grid">
                    <Field label="Provider" value={selectedCase.level1.provider} />
                    <Field label="Bill month" value={selectedCase.level1.bill_month ?? "Not shown"} />
                    <Field label="Tariff" value={selectedCase.level1.tariff ?? "Not shown"} />
                    <Field label="Sanctioned load" value={number(selectedCase.level1.sanctioned_load_kw, "kW")} />
                    <Field label="Reading date" value={selectedCase.level1.reading_date ?? "Not shown"} />
                    <Field label="Issue date" value={selectedCase.level1.issue_date ?? "Not shown"} />
                    <Field label="Due date" value={selectedCase.level1.due_date ?? "Not shown"} />
                    <Field label="Meter readings" value={`${number(selectedCase.level1.previous_reading)} → ${number(selectedCase.level1.current_reading)}`} />
                    <Field label="Units consumed" value={number(selectedCase.level1.units_consumed, "units")} emphasis />
                    <Field label="Total charges" value={money(selectedCase.level1.total_charges)} />
                    <Field label="Total taxes" value={money(selectedCase.level1.total_taxes)} />
                    <Field label="Current bill" value={money(selectedCase.level1.current_bill)} emphasis />
                    <Field label="Arrears" value={money(selectedCase.level1.arrears)} />
                    <Field label="Payable by due date" value={money(selectedCase.level1.payable_within_due_date)} />
                    <Field label="Payable after due date" value={money(selectedCase.level1.payable_after_due_date)} />
                  </div>
                  <LineItems title="Charge lines" items={selectedCase.level1.charges.map((item) => ({ label: item.type, amount: item.amount }))} />
                  <LineItems title="Tax lines" items={selectedCase.level1.taxes.map((item) => ({ label: item.type, amount: item.amount }))} />
                </section>
              </div>

              <section className="surface validation-panel">
                <div className="section-title">
                  <div><p className="eyebrow">Deterministic review</p><h3>Four official bill checks</h3></div>
                  {selectedCase.validation.qualityAdvisory && <span className="advisory-tag">Quality advisory</span>}
                </div>
                <div className="checks-grid">
                  {Object.values(selectedCase.validation.checks).map((check) => (
                    <article className="check-card" key={check.id}>
                      <div className="check-heading">
                        <h4>{check.label}</h4>
                        <span className={`status-pill ${statusClass(check.status)}`}>{check.status}</span>
                      </div>
                      <p className="check-equation">
                        Expected {check.expected === null ? "not available" : number(check.expected, check.unit)}
                        <span> · </span>
                        Printed {check.actual === null ? "not available" : number(check.actual, check.unit)}
                      </p>
                      <p className="check-explanation">{check.explanation}</p>
                      {check.diagnosticNote && <p className="diagnostic-note">{check.diagnosticNote}</p>}
                    </article>
                  ))}
                </div>
                {selectedCase.validation.diagnostics.length > 0 && (
                  <div className="diagnostics">
                    <h4>Reconciliation diagnostics</h4>
                    {selectedCase.validation.diagnostics.map((item) => (
                      <p key={item.id}><b>{item.severity === "warning" ? "Review" : "Note"}:</b> {item.message}</p>
                    ))}
                  </div>
                )}
                {selectedCase.validation.caseStatusReasons.length > 0 && (
                  <p className="status-reasons">Review reasons: {selectedCase.validation.caseStatusReasons.join(" ")}</p>
                )}
                {selectedCase.qc.pass2_triggered && (
                  <div className="pass2-note">
                    <b>Focused verification pass ran.</b>
                    {selectedCase.qc.pass2_reasons.map((reason) => <span key={reason}>{reason}</span>)}
                  </div>
                )}
                {selectedCase.extended.quality_flags.length > 0 && (
                  <p className="caption">Image/data advisories: {selectedCase.extended.quality_flags.join(", ")}</p>
                )}
              </section>

              <div className="answer-layout">
                <section className="surface qa-panel">
                  <div className="section-title">
                    <div><p className="eyebrow">Grounded in computed facts</p><h3>Q&amp;A responses</h3></div>
                    <span className="small-tag">Q1–Q12</span>
                  </div>
                  <div className="answers-list">
                    {selectedCase.questions.map((question) => (
                      <details className="answer-item" key={question.id}>
                        <summary><span className="question-id">{question.id}</span><span>{question.text}</span></summary>
                        <p className="answer-text">{selectedCase.answers[question.id]}</p>
                        <button className="text-button" onClick={() => createDraft(question.id)} disabled={busyAction === `draft-${question.id}`}>
                          {busyAction === `draft-${question.id}` ? "Drafting…" : "Draft customer reply"}
                        </button>
                      </details>
                    ))}
                  </div>
                </section>

                <div className="assist-column">
                  <section className="surface ask-panel">
                    <div className="section-title">
                      <div><p className="eyebrow">Staff assistant</p><h3>Ask about this bill</h3></div>
                    </div>
                    <form onSubmit={askCustomQuestion}>
                      <label className="field-label" htmlFor="custom-question">Your question</label>
                      <textarea id="custom-question" value={customQuestion} onChange={(event) => setCustomQuestion(event.target.value)} maxLength={1200} placeholder="Ask about a printed charge or a verified calculation…" />
                      <button className="button button-primary full-width" disabled={busyAction === "ask" || !customQuestion.trim()}>
                        {busyAction === "ask" ? "Checking verified bill data…" : "Ask Gemini"}
                      </button>
                    </form>
                    {customAnswer && <div className="assistant-answer">{customAnswer}</div>}
                    <p className="caption">Responses use this bill’s extracted fields and deterministic analytics; remove personal identifiers from questions.</p>
                  </section>

                  <section className="surface draft-panel">
                    <div className="section-title">
                      <div><p className="eyebrow">Staff-reviewed message</p><h3>Draft customer reply</h3></div>
                    </div>
                    <label className="field-label" htmlFor="draft-language">Language</label>
                    <select
                      id="draft-language"
                      value={draftLanguage}
                      onChange={(event) => {
                        setDraftLanguage(event.target.value as "en" | "ur");
                        setDraftReply("");
                        setDraftGeneratedWithGemini(false);
                      }}
                    >
                      <option value="en">English</option>
                      <option value="ur">Urdu</option>
                    </select>
                    <textarea className="draft-textarea" value={draftReply} onChange={(event) => {
                      setDraftReply(event.target.value);
                      setDraftGeneratedWithGemini(false);
                    }} placeholder={draftQuestionId ? "Your generated draft will appear here, or type text for Gemini to rewrite." : "Type draft text here, or choose “Draft customer reply” beside a verified answer."} />
                    <div className="button-row">
                      <button
                        className="button button-primary"
                        onClick={() => draftReply.trim() ? generateTypedDraft() : draftQuestionId && createDraft(draftQuestionId)}
                        disabled={(!draftQuestionId && !draftReply.trim()) || busyAction.startsWith("draft-")}
                      >
                        {busyAction.startsWith("draft-") ? "Generating with Gemini…" : "Generate with Gemini"}
                      </button>
                      <button className="button button-secondary" onClick={copyDraft} disabled={!draftReply}>Copy reply</button>
                      <span className="caption">
                        {draftGeneratedWithGemini
                          ? `Generated by Gemini from ${draftQuestionId}; review and edit before sending.`
                          : draftQuestionId
                            ? `Selected answer: ${draftQuestionId}. Generate a Gemini draft, then review it before sending.`
                            : "Select “Draft customer reply” beside a verified answer first."}
                      </span>
                    </div>
                  </section>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
      <footer className="page-footer">
        <span>Deterministic calculations · Human review required before customer communication</span>
        <span>Challenge-provided bills only · Free Tier data-use terms apply</span>
      </footer>
    </main>
  );
}

function Field({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return <div className={`field-cell ${emphasis ? "field-emphasis" : ""}`}><span>{label}</span><b>{value}</b></div>;
}

function LineItems({ title, items }: { title: string; items: Array<{ label: string; amount: number }> }) {
  if (items.length === 0) return null;
  return (
    <div className="line-items">
      <h4>{title}</h4>
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`}><span>{item.label}</span><b>{money(item.amount)}</b></div>
      ))}
    </div>
  );
}
