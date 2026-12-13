import { useEffect, useState } from 'react';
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

// ───────────────────────────── Insights: digest, handover, suppliers, forecast, nudges ─────────────────────────────

const TONE_STYLE: Record<string, string> = {
  critical: 'bg-red-100 text-red-800', warn: 'bg-amber-100 text-amber-800', info: 'bg-blue-100 text-blue-800', good: 'bg-green-100 text-green-800'
};
interface InsightLine { label: string; detail: string; tone: string }

function InsightList({ lines }: { lines: InsightLine[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {lines.map(line => (
        <li key={line.label} className="flex items-start gap-2">
          <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${TONE_STYLE[line.tone] ?? TONE_STYLE.info}`}>{line.label}</span>
          <span className="text-gray-700">{line.detail}</span>
        </li>
      ))}
    </ul>
  );
}

/** Hook for read-only GET advice that the user triggers. */
function useFetchAdvice<T>(url: string, token: string | null, failure: string) {
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const res = await api.get(url, authHeaders(token));
      setData(res.data as T);
    } catch (error) {
      toast.error(errorText(error, failure));
    } finally {
      setBusy(false);
    }
  };
  return { data, busy, run };
}

interface Digest { source: 'gemini' | 'rules'; headline: string; items: InsightLine[]; summary: string; notice: string }

/** Daily digest for any role. The same text is also delivered as a DAILY_DIGEST notification when the scheduler is enabled. */
export function DailyDigestCard({ token }: { token: string | null }) {
  const { data, busy, run } = useFetchAdvice<Digest>('/api/ai/digest', token, 'Unable to build today\'s digest.');
  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>Today's digest</AiButton>
      {data && (
        <div className="mt-3 space-y-2">
          <p className="text-sm font-semibold text-gray-800">{data.headline}</p>
          <p className="text-sm text-gray-700">{data.summary}</p>
          <InsightList lines={data.items} />
          <SourceBadge source={data.source} notice={data.notice} />
        </div>
      )}
    </div>
  );
}

interface Handover { source: 'gemini' | 'rules'; priorities: InsightLine[]; summary: string; notice: string }

/** Manager shift handover across incidents, counts, returns and orders. */
export function ShiftHandoverPanel({ token }: { token: string | null }) {
  const { data, busy, run } = useFetchAdvice<Handover>('/api/ai/handover', token, 'Unable to build the handover brief.');
  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>Shift handover brief</AiButton>
      {data && (
        <div className="mt-3 space-y-2">
          <p className="text-sm text-gray-700">{data.summary}</p>
          <InsightList lines={data.priorities} />
          <SourceBadge source={data.source} notice={data.notice} />
        </div>
      )}
    </div>
  );
}

interface SupplierRow { id: string; name: string; reliability: string; flags: string[]; narrative: string; fillRatePct: number | null; posOpen: number; atRiskItems: number }
interface SupplierResult { source: 'gemini' | 'rules'; suppliers: SupplierRow[]; overall: string; notice: string }
const RELIABILITY_STYLE: Record<string, string> = {
  GOOD: 'bg-green-100 text-green-800', WATCH: 'bg-amber-100 text-amber-800', POOR: 'bg-red-100 text-red-800', NO_HISTORY: 'bg-gray-100 text-gray-600'
};

/** Admin supplier reliability review. Ratings are computed in code from PO history. */
export function SupplierInsightsPanel({ token }: { token: string | null }) {
  const { data, busy, run } = useFetchAdvice<SupplierResult>('/api/ai/suppliers/insights', token, 'Unable to review suppliers.');
  return (
    <div className="mb-4 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>Review suppliers</AiButton>
      {data && (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-gray-700">{data.overall}</p>
          {data.suppliers.map(supplier => (
            <div key={supplier.id} className="rounded border border-gray-200 bg-white p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-gray-800">{supplier.name}</span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${RELIABILITY_STYLE[supplier.reliability] ?? RELIABILITY_STYLE.NO_HISTORY}`}>{supplier.reliability.replace('_', ' ')}</span>
                {supplier.fillRatePct !== null && <span className="text-xs text-gray-500">fill rate {supplier.fillRatePct}%</span>}
              </div>
              {supplier.narrative && <p className="mt-1 text-gray-700">{supplier.narrative}</p>}
              {supplier.flags.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs text-gray-600">{supplier.flags.map(flag => <li key={flag}>{flag}</li>)}</ul>}
            </div>
          ))}
          <SourceBadge source={data.source} notice={data.notice} />
        </div>
      )}
    </div>
  );
}

interface ForecastResult {
  source: 'gemini' | 'rules'; risk: string; trend: string; daysRemaining: number | null; stockOutDate: string | null;
  reorderByDate: string | null; recommendedQty: number; signals: string[]; explanation: string; notice: string;
}
const RISK_STYLE: Record<string, string> = { NONE: 'text-green-700', LOW: 'text-green-700', MEDIUM: 'text-amber-700', HIGH: 'text-red-700' };

/** Explains one item's demand forecast. Dates and quantities come from code, not the model. */
export function ForecastInsightBox({ itemId, token }: { itemId: string; token: string | null }) {
  const { data, busy, run } = useFetchAdvice<ForecastResult>(`/api/ai/items/${itemId}/forecast-insight`, token, 'Unable to analyse this forecast.');
  return (
    <div className="mt-2 rounded-md border border-violet-200 bg-violet-50/50 p-3">
      <AiButton busy={busy} onClick={run}>Explain this forecast</AiButton>
      {data && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="text-gray-700">
            <span className={`font-bold ${RISK_STYLE[data.risk] ?? ''}`}>{data.risk} risk, demand {data.trend.toLowerCase().replace('_', ' ')}. </span>
            {data.explanation}
          </p>
          <p className="text-xs text-gray-600">
            {data.daysRemaining !== null && <>Cover: {data.daysRemaining} day(s). </>}
            {data.stockOutDate && <>Stock-out about {data.stockOutDate}. </>}
            {data.reorderByDate && <>Reorder by {data.reorderByDate}. </>}
            {data.recommendedQty > 0 && <>Suggested quantity {data.recommendedQty}.</>}
          </p>
          <ul className="list-disc pl-5 text-xs text-gray-600">{data.signals.map(signal => <li key={signal}>{signal}</li>)}</ul>
          <SourceBadge source={data.source} notice={data.notice} />
        </div>
      )}
    </div>
  );
}

interface NudgeResult { source: 'gemini' | 'rules'; nudges: { kind: string; id: string; title: string; detail: string; priority: string }[]; summary: string; notice: string }

/** Operator banner: items waiting on the operator, such as confirming a manager-resolved incident. Loads on mount. */
export function OperatorNudgeBanner({ token, language = 'English', onOpenIncidents }: { token: string | null; language?: string; onOpenIncidents?: () => void }) {
  const [data, setData] = useState<NudgeResult | null>(null);
  useEffect(() => {
    if (!token) return;
    let active = true;
    api.get(`/api/ai/my-nudges?language=${encodeURIComponent(language)}`, authHeaders(token))
      .then(res => { if (active) setData(res.data as NudgeResult); })
      .catch(() => { /* advisory only; stay silent */ });
    return () => { active = false; };
  }, [token, language]);
  if (!data || data.nudges.length === 0) return null;
  return (
    <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-semibold text-amber-900">{data.summary}</p>
      <ul className="mt-1 list-disc pl-5 text-amber-900">{data.nudges.map(nudge => <li key={`${nudge.kind}-${nudge.id}`}>{nudge.title}: {nudge.detail}</li>)}</ul>
      {onOpenIncidents && <button type="button" onClick={onOpenIncidents} className="mt-2 text-xs font-semibold text-amber-800 underline">Review now</button>}
      <SourceBadge source={data.source} notice={data.notice} />
    </div>
  );
}

// ─── Enterprise Operations Assistant: calls the deployed ADK agent through the AIMS server ───

interface AgentReply {
  answer: string;
  toolCalls: { name: string; args: Record<string, unknown> }[];
  toolResults: { name: string; response: unknown }[];
  model: string | null;
  user: { id: string; role: string };
  readOnly: boolean;
  screened?: boolean;
}
const AGENT_EXAMPLES = [
  'How many incidents are pending review?',
  'Which SKUs are low on stock?',
  'Delete all low stock alerts'
];

export function EnterpriseAgentPanel({ token, role }: { token: string | null; role: string }) {
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState<AgentReply | null>(null);
  const [asked, setAsked] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const ask = async (text: string) => {
    if (!text.trim()) return;
    setBusy(true); setError(''); setAsked(text);
    try { setReply((await api.post('/api/ai/enterprise-agent', { question: text }, { headers: { Authorization: `Bearer ${token}` }, timeout: 90000 })).data); }
    catch (err) { setReply(null); setError(errorText(err, 'The agent is unavailable right now.')); }
    finally { setBusy(false); }
  };

  return (
    <div className="bg-white p-6 rounded-lg shadow-sm border border-violet-200">
      <div className="flex items-center gap-2 mb-1"><Sparkles className="text-violet-600" size={22} /><h2 className="text-xl font-bold text-gray-800">Enterprise Operations Assistant</h2></div>
      <p className="text-sm text-gray-500 mb-1">Calls the ADK agent deployed on Vertex AI Agent Runtime. The agent reads AIMS through five GET-only tools and cannot change any record. Each question is recorded in the audit log with your identity.</p>
      <p className="mb-4 text-xs text-gray-500">Signed in as <span className="font-semibold">{role}</span>. Available to Manager and Admin only; the server rejects Viewers.</p>
      <form onSubmit={event => { event.preventDefault(); void ask(question); }} className="flex gap-2">
        <input value={question} onChange={event => setQuestion(event.target.value)} maxLength={500} placeholder="e.g. How many incidents are pending review?" aria-label="Question for the enterprise agent"
          className="flex-1 rounded border border-gray-300 px-3 py-2 text-sm" />
        <button type="submit" disabled={busy || !question.trim()} className="inline-flex items-center gap-1.5 rounded bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Ask
        </button>
      </form>
      <div className="mt-3 flex flex-wrap gap-2">
        {AGENT_EXAMPLES.map(example => (
          <button key={example} type="button" disabled={busy} onClick={() => { setQuestion(example); void ask(example); }} className="rounded-full border border-gray-300 bg-gray-50 px-3 py-1 text-xs text-gray-700 hover:bg-gray-100 disabled:opacity-60">{example}</button>
        ))}
      </div>
      {error && <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {reply && (
        <div className="mt-5 space-y-3">
          <p className="text-xs text-gray-500">Question: {asked}</p>
          <p className="whitespace-pre-wrap text-sm text-gray-800">{reply.answer}</p>
          <div className="rounded border border-gray-200 bg-gray-50 p-3 text-xs text-gray-700">
            <p><span className="font-semibold">Tools called:</span> {reply.toolCalls.length ? reply.toolCalls.map(call => call.name).join(', ') : 'none (no data was read)'}</p>
            <p><span className="font-semibold">Mode:</span> {reply.readOnly ? 'read-only' : 'unknown'} · <span className="font-semibold">Asked as:</span> {reply.user.role} · <span className="font-semibold">Model Armor:</span> {reply.screened ? 'prompt screened' : 'not screened'}{reply.model ? <> · <span className="font-semibold">Model:</span> {reply.model}</> : null}</p>
          </div>
          {reply.toolResults.map((result, index) => (
            <details key={index} className="rounded border border-gray-200 bg-gray-50 p-2">
              <summary className="cursor-pointer text-xs font-semibold text-gray-600">Tool result: {result.name}</summary>
              <pre className="mt-2 max-h-56 overflow-auto text-[11px] text-gray-700">{JSON.stringify(result.response, null, 2)}</pre>
            </details>
          ))}
          <p className="text-[11px] text-gray-500"><span className="mr-1 rounded bg-violet-100 px-1.5 py-0.5 font-semibold text-violet-700">ADK agent</span>Counts come from AIMS tools; the agent only writes the explanation.</p>
        </div>
      )}
    </div>
  );
}