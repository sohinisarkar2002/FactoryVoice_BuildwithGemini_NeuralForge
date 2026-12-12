import { useState } from 'react';
import { isAxiosError } from 'axios';
import toast from 'react-hot-toast';
import { Sparkles, Loader2, Send } from 'lucide-react';
import api from '../api';

/**
 * Role copilot UI for Manager and Admin dashboards.
 * Every panel is advisory: it fills in text or pre-selects an option, and the human
 * still presses the existing action button (Resolve / Approve / Create PO / Re-queue).
 */

const AI_TIMEOUT = 45000;
const authHeaders = (token: string | null) => ({ headers: { Authorization: `Bearer ${token}` }, timeout: AI_TIMEOUT });
const errorText = (error: unknown, fallback: string) =>
  isAxiosError(error) ? (error.response?.data?.message as string | undefined) ?? fallback : fallback;

interface SourceBadgeProps { source: 'gemini' | 'rules'; notice?: string }
function SourceBadge({ source, notice }: SourceBadgeProps) {
  return (
    <p className="mt-2 text-[11px] text-gray-500">
      <span className={`mr-1 rounded px-1.5 py-0.5 font-semibold ${source === 'gemini' ? 'bg-violet-100 text-violet-700' : 'bg-gray-200 text-gray-600'}`}>
        {source === 'gemini' ? 'Gemini' : 'Rules'}
      </span>
      {notice}
    </p>
  );
}

function AiButton({ busy, onClick, children }: { busy: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" disabled={busy} onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded border border-violet-300 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-60">
      {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
      {children}
    </button>
  );
}

const SEVERITY_STYLE: Record<string, string> = {
  LOW: 'bg-green-100 text-green-800', MEDIUM: 'bg-yellow-100 text-yellow-800',
  HIGH: 'bg-orange-100 text-orange-800', CRITICAL: 'bg-red-100 text-red-800'
};

/** Hook shared by the three manager advice boxes. */
function useAdvice<T>(url: string, token: string | null, failure: string) {
  const [advice, setAdvice] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const res = await api.post(url, null, authHeaders(token));
      setAdvice(res.data as T);
    } catch (error) {
      toast.error(errorText(error, failure));
    } finally {
      setBusy(false);
    }
  };
  return { advice, busy, run };
}

// ───────────────────────────── Manager ─────────────────────────────

interface TriageAdvice {
  source: 'gemini' | 'rules'; severity: string; likelyCause: string; suggestedActions: string[];
  draftResolutionNote: string; relatedIncidentIds: string[]; recurrence: { count: number; windowDays: number }; notice: string;
}

export function IncidentTriageBox({ incidentId, token, onUseNote }: { incidentId: string; token: string | null; onUseNote: (note: string) => void }) {
  const { advice, busy, run } = useAdvice<TriageAdvice>(`/api/ai/incidents/${incidentId}/triage`, token, 'Unable to triage this incident.');
  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>AI triage brief</AiButton>
      {advice && (
        <div className="mt-3 space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded px-2 py-0.5 text-xs font-bold ${SEVERITY_STYLE[advice.severity] ?? 'bg-gray-100 text-gray-700'}`}>{advice.severity}</span>
            {advice.recurrence.count > 0 && <span className="text-xs text-amber-700">{advice.recurrence.count} similar report(s) in {advice.recurrence.windowDays} days</span>}
          </div>
          <p className="text-gray-700"><span className="font-semibold">Likely cause: </span>{advice.likelyCause}</p>
          <ul className="list-disc pl-5 text-gray-700">{advice.suggestedActions.map(action => <li key={action}>{action}</li>)}</ul>
          <button type="button" onClick={() => onUseNote(advice.draftResolutionNote)} className="text-xs font-semibold text-violet-700 underline">Use draft resolution note</button>
          <SourceBadge source={advice.source} notice={advice.notice} />
        </div>
      )}
    </div>
  );
}

interface CycleAdvice {
  source: 'gemini' | 'rules'; recommendation: 'APPROVE' | 'RECOUNT' | 'REJECT'; explanation: string;
  signals: string[]; draftReviewNote: string; notice: string;
}

export function CycleCountAdviceBox({ cycleCountId, token, onUseNote }: { cycleCountId: string; token: string | null; onUseNote: (note: string) => void }) {
  const { advice, busy, run } = useAdvice<CycleAdvice>(`/api/ai/cycle-counts/${cycleCountId}/advice`, token, 'Unable to analyse this count.');
  const tone = advice?.recommendation === 'APPROVE' ? 'text-green-700' : advice?.recommendation === 'REJECT' ? 'text-red-700' : 'text-amber-700';
  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>Explain this variance</AiButton>
      {advice && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="text-gray-700"><span className={`font-bold ${tone}`}>Suggested: {advice.recommendation === 'RECOUNT' ? 'ask for a recount (reject)' : advice.recommendation.toLowerCase()}. </span>{advice.explanation}</p>
          <ul className="list-disc pl-5 text-xs text-gray-600">{advice.signals.map(signal => <li key={signal}>{signal}</li>)}</ul>
          <button type="button" onClick={() => onUseNote(advice.draftReviewNote)} className="text-xs font-semibold text-violet-700 underline">Use draft review note</button>
          <SourceBadge source={advice.source} notice={advice.notice} />
        </div>
      )}
    </div>
  );
}

interface RmaAdvice {
  source: 'gemini' | 'rules'; recommendedStatus: 'RESTOCKED' | 'DAMAGED_SCRAPPED'; rationale: string;
  inspectionChecklist: string[]; flags: string[]; draftResolutionNote: string; notice: string;
}

export function RmaAdviceBox({ rmaId, token, onUse }: { rmaId: string; token: string | null; onUse: (status: 'RESTOCKED' | 'DAMAGED_SCRAPPED', note: string) => void }) {
  const { advice, busy, run } = useAdvice<RmaAdvice>(`/api/ai/rma/${rmaId}/advice`, token, 'Unable to analyse this return.');
  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>Suggest disposition</AiButton>
      {advice && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="text-gray-700"><span className="font-bold">Suggested: {advice.recommendedStatus.replace('_', ' / ')}. </span>{advice.rationale}</p>
          <ul className="list-disc pl-5 text-xs text-gray-600">{advice.inspectionChecklist.map(step => <li key={step}>{step}</li>)}</ul>
          {advice.flags.map(flag => <p key={flag} className="text-xs text-amber-700">⚠ {flag}</p>)}
          <button type="button" onClick={() => onUse(advice.recommendedStatus, advice.draftResolutionNote)} className="text-xs font-semibold text-violet-700 underline">Pre-fill form (you still confirm)</button>
          <SourceBadge source={advice.source} notice={advice.notice} />
        </div>
      )}
    </div>
  );
}

// ───────────────────────────── Admin ─────────────────────────────

interface PoSuggestion {
  itemId: string; sku: string; name: string; supplierId: string | null; supplierName: string | null; suggestedQty: number;
  stockLevel: number; reorderPoint: number; daysRemaining: number | null; urgency: 'HIGH' | 'MEDIUM'; rationale: string;
}

export function PoSuggestionsPanel({ token, onCreated }: { token: string | null; onCreated: () => void }) {
  const [data, setData] = useState<{ source: 'gemini' | 'rules'; suggestions: PoSuggestion[]; notice: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    try { setData((await api.get('/api/ai/purchase-orders/suggestions', authHeaders(token))).data); }
    catch (error) { toast.error(errorText(error, 'Unable to load suggestions.')); }
    finally { setBusy(false); }
  };

  const create = async (entry: PoSuggestion) => {
    setCreating(entry.itemId);
    try {
      await api.post('/api/purchase-orders', {
        itemId: entry.itemId, supplierId: entry.supplierId ?? undefined, suggestedQty: entry.suggestedQty,
        notes: `AI-assisted draft: ${entry.rationale}`.slice(0, 500)
      }, authHeaders(token));
      toast.success(`Draft PO created for ${entry.sku}.`);
      setData(prev => prev && { ...prev, suggestions: prev.suggestions.filter(s => s.itemId !== entry.itemId) });
      onCreated();
    } catch (error) { toast.error(errorText(error, 'Unable to create the draft PO.')); }
    finally { setCreating(null); }
  };

  return (
    <div className="bg-white p-6 rounded-lg shadow-sm border border-violet-200">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2"><Sparkles className="text-violet-600" size={20} /><h3 className="text-lg font-bold text-gray-800">AI Purchase Order Suggestions</h3></div>
        <AiButton busy={busy} onClick={load}>Analyse stock &amp; demand</AiButton>
      </div>
      {!data && <p className="text-sm text-gray-500">Combines current stock, 30-day demand and supplier lead time. You review each draft before it is created.</p>}
      {data && data.suggestions.length === 0 && <p className="text-sm text-gray-500 italic">{data.notice}</p>}
      {data && data.suggestions.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50"><tr>
              <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">Item</th>
              <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">Supplier</th>
              <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
              <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">Why</th>
              <th className="px-3 py-2" />
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {data.suggestions.map(entry => (
                <tr key={entry.itemId}>
                  <td className="px-3 py-2 font-mono text-xs font-semibold text-blue-700">{entry.sku}<div className="font-sans font-normal text-gray-500">{entry.name}</div>{entry.urgency === 'HIGH' && <span className="rounded bg-red-100 px-1.5 text-[10px] font-bold text-red-700">URGENT</span>}</td>
                  <td className="px-3 py-2 text-gray-700">{entry.supplierName ?? <span className="italic text-gray-400">none — set a preferred supplier</span>}</td>
                  <td className="px-3 py-2 font-semibold">{entry.suggestedQty}</td>
                  <td className="px-3 py-2 text-xs text-gray-600 max-w-sm">{entry.rationale}</td>
                  <td className="px-3 py-2 text-right"><button disabled={creating === entry.itemId} onClick={() => create(entry)} className="rounded bg-blue-600 px-3 py-1 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60">Create draft PO</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <SourceBadge source={data.source} notice={data.notice} />}
    </div>
  );
}

interface QuarantineFix {
  source: 'gemini' | 'rules'; explanation: string; canFix: boolean; fileName: string; proposedPayload: string | null;
  changes: string[]; skuKnown: boolean | null; skuSuggestions: string[]; notice: string;
}

export function QuarantineFixBox({ entryId, token, onApplied }: { entryId: string; token: string | null; onApplied: () => void }) {
  const [fix, setFix] = useState<QuarantineFix | null>(null);
  const [payload, setPayload] = useState('');
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);

  const suggest = async () => {
    setBusy(true);
    try {
      const data = (await api.post(`/api/ai/quarantine/${entryId}/fix`, null, authHeaders(token))).data as QuarantineFix;
      setFix(data);
      setPayload(data.proposedPayload ?? '');
    } catch (error) { toast.error(errorText(error, 'Unable to analyse this file.')); }
    finally { setBusy(false); }
  };

  const apply = async () => {
    setApplying(true);
    try {
      await api.post(`/api/ai/quarantine/${entryId}/apply`, { payload }, authHeaders(token));
      toast.success('Corrected file re-queued. Review it in EDI Approvals.');
      onApplied();
    } catch (error) { toast.error(errorText(error, 'The corrected file was rejected.')); }
    finally { setApplying(false); }
  };

  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={suggest}>Explain &amp; suggest a fix</AiButton>
      {fix && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="text-gray-700">{fix.explanation}</p>
          {fix.changes.length > 0 && <ul className="list-disc pl-5 text-xs text-gray-600">{fix.changes.map(change => <li key={change}>{change}</li>)}</ul>}
          {fix.skuKnown === false && (
            <p className="text-xs text-amber-700">⚠ This SKU does not exist in inventory.{fix.skuSuggestions.length > 0 && <> Did you mean: <strong>{fix.skuSuggestions.join(', ')}</strong>? Edit the file below if so; otherwise create the item first.</>}</p>
          )}
          {fix.canFix ? (
            <>
              <textarea aria-label="Corrected file" value={payload} onChange={event => setPayload(event.target.value)} maxLength={8000}
                className="w-full rounded border border-gray-300 bg-white p-2 font-mono text-[11px] h-32" />
              <button type="button" disabled={applying || !payload.trim()} onClick={apply} className="rounded bg-violet-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-60">Apply &amp; re-queue</button>
            </>
          ) : <p className="text-xs text-gray-600">No safe automatic correction was found.</p>}
          <SourceBadge source={fix.source} notice={fix.notice} />
        </div>
      )}
    </div>
  );
}

interface AskAnswer { source: 'gemini' | 'rules'; answer: string; toolsUsed: string[]; data: Record<string, unknown>[]; notice: string }

const EXAMPLES = [
  'Which SKUs will stock out in the next 2 weeks?',
  'Which machines had the most incidents this month?',
  'How many orders are past their SLA?',
  'Which items have the most returns?'
];

export function AskFactoryVoicePanel({ token }: { token: string | null }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<AskAnswer | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = async (text: string) => {
    if (!text.trim()) return;
    setBusy(true);
    try { setAnswer((await api.post('/api/ai/ask', { question: text }, authHeaders(token))).data); }
    catch (error) { toast.error(errorText(error, 'Unable to answer right now.')); }
    finally { setBusy(false); }
  };

  return (
    <div className="bg-white p-6 rounded-lg shadow-sm border border-violet-200">
      <div className="flex items-center gap-2 mb-1"><Sparkles className="text-violet-600" size={22} /><h2 className="text-xl font-bold text-gray-800">Ask FactoryVoice</h2></div>
      <p className="text-sm text-gray-500 mb-4">Ask about stock, incidents, orders and returns in plain language. FactoryVoice answers from live AIMS data using read-only tools and cannot change anything.</p>
      <form onSubmit={event => { event.preventDefault(); void ask(question); }} className="flex gap-2">
        <input value={question} onChange={event => setQuestion(event.target.value)} maxLength={500} placeholder="e.g. Which SKUs will stock out in 2 weeks?" aria-label="Question"
          className="flex-1 rounded border border-gray-300 px-3 py-2 text-sm" />
        <button type="submit" disabled={busy || !question.trim()} className="inline-flex items-center gap-1.5 rounded bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Ask
        </button>
      </form>
      <div className="mt-3 flex flex-wrap gap-2">
        {EXAMPLES.map(example => (
          <button key={example} type="button" onClick={() => { setQuestion(example); void ask(example); }} className="rounded-full border border-gray-300 bg-gray-50 px-3 py-1 text-xs text-gray-700 hover:bg-gray-100">{example}</button>
        ))}
      </div>
      {answer && (
        <div className="mt-5 space-y-3">
          <p className="whitespace-pre-wrap text-sm text-gray-800">{answer.answer}</p>
          {answer.data.map((block, index) => (
            <details key={index} className="rounded border border-gray-200 bg-gray-50 p-2" open={answer.source === 'rules'}>
              <summary className="cursor-pointer text-xs font-semibold text-gray-600">Data used: {String(block.tool)}</summary>
              <pre className="mt-2 max-h-56 overflow-auto text-[11px] text-gray-700">{JSON.stringify(block, null, 2)}</pre>
            </details>
          ))}
          <SourceBadge source={answer.source} notice={answer.notice} />
        </div>
      )}
    </div>
  );
}
