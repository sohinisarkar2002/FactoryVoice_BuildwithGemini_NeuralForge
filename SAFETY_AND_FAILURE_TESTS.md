# FactoryVoice — Safety and Failure Tests

What was tested, how, what happened, and what was **not** tested. Everything here was run on **13 Dec 2026** against the working tree based on commit `283bca7` plus uncommitted changes. Headline figures are in [`DEMO_EVIDENCE.md`](DEMO_EVIDENCE.md); this file is the safety-focused view.

**Level of evidence.** These are unit and component tests. FactoryVoice's real adapter and workflow code run against an in-memory stand-in for AIMS (`httpx.MockTransport`). They prove what FactoryVoice sends and refuses to send. They do **not** prove the behaviour of the deployed AIMS server, the real database, or the live Gemini model, and **no live microphone session was run**.

Run everything: `python -m pytest FactoryVoice_BuildwithGemini_NeuralForge/tests -q` (260 passed on the date above).

## 1. Confirmation gate: no confirmation, no write

| Scenario | Test | Result |
|---|---|---|
| Model tries to confirm in the same turn as the proposal | `test_no_aims_write_without_explicit_confirmation` | Blocked, 0 writes |
| Read-back finished but the operator has not spoken | same | Blocked, 0 writes |
| Operator says "no, wait, recount" | same, and `test_no_wait_cancels_the_pending_confirmation` | `NOT_CONFIRMED`, 0 writes |
| Unrelated speech ("the belt is loud") | same | Not confirmed, 0 writes |
| Wrong proposal id | same | Blocked, 0 writes |
| On-screen Decline | `test_declining_on_screen_discards_the_draft_and_writes_nothing` | Draft discarded, 0 writes |
| Model-supplied "operator said yes" quote | same test, step 2 | Ignored; only the session's own transcript counts |

## 2. Noise, hesitation and unclear replies

| Scenario | Test | Result |
|---|---|---|
| Noise-like fragments after a read-back: `""`, `...`, `uh`, `hmm`, `[noise]`, `s s s`, `ye`, `ess`, `kya` | `test_noise_like_fragments_never_confirm` (9 cases) | None confirms; 0 writes |
| "yes but change it", "hmm yeah maybe", "haan lekin thoda badlo", "yes but I am not sure", "ha kintu ektu bodlao" | `test_a_yes_with_a_hedge_is_not_a_confirmation` | `UNCLEAR` (asks again) |
| Hedged "yes" on a live proposal | `test_hedged_yes_leaves_the_proposal_pending_and_writes_nothing` | `NEEDS_CLEAR_CONFIRMATION`, 0 writes. A later bare "yes" cannot rescue that proposal; a fresh read-back is needed (fails safe) |
| Ordinary sentences containing "right"/"ok" ("the order is right here on the rack") | `test_ordinary_sentences_containing_weak_words_are_never_a_yes` | Never YES |
| Scripted benchmark, 56 replies (EN, HI, BN, Hinglish, Banglish; clean, noisy, ambiguous) | `python -m benchmarks.run` | 56/56 as labelled, **0 false accepts** |

Limits: these are typed transcripts, not recorded audio. The 24 Hinglish/Banglish cases were written by the developer, so the benchmark is a regression guard, not an independent accuracy estimate. How well Gemini Live transcribes noisy speech was **not measured**.

Known behaviour: "haan, no problem, kar do" is classified NO (the safe direction); the operator is asked again.

## 3. Corrections and interruptions

| Scenario | Test | Result |
|---|---|---|
| Operator corrects a count (12 → 14) | `test_spoken_correction_replaces_the_proposed_count…` | Old proposal blocked; AIMS stores exactly `[14]` |
| Operator corrects the machine (M-12 → M-101) | `test_operator_corrects_the_machine_id_and_only_the_corrected_draft_is_confirmable` | Old proposal `BLOCKED`; only the corrected draft creates a ticket; read-back names M-101 only |
| "yes" spoken over an unfinished read-back | `test_yes_spoken_over_an_unfinished_readback_is_not_a_confirmation` | Not accepted, 0 writes |
| Connection drops, operator reconnects | `test_a_proposal_cannot_be_confirmed_from_a_new_session_after_a_disconnect` | Old proposal id is dead in the new session, 0 writes |

**Barge-in is not claimed to be reliable.** The code surfaces an `interrupted` event and treats it as a turn boundary, and the tests above cover the resulting state machine. Real microphone barge-in, echo and overlapping speech were **not** tested.

## 4. Duplicate protection

| Scenario | Test | Result |
|---|---|---|
| Same confirmed request replayed 5 times | `test_replaying_the_same_confirmed_request_leaves_one_record` | **1 record** |
| Same idempotency key replayed at the adapter | `test_idempotency_key_replayed_at_the_adapter_level…` | `ALREADY_PROCESSED`, same id, 1 record |
| Open ticket already exists for the machine | existing `test_workflow.py` duplicate-check tests | Proposal blocked until the operator says it is a different fault |

The server-side half (AIMS honouring `sourceRequestId`) is mimicked by the stand-in; it was **not** exercised against the real database (see §8).

## 5. Invalid or hostile model output

| Scenario | Test | Result |
|---|---|---|
| Bad counts: -1, `"twelve"`, 12.5, `None`, `True`, `[12]`, `{"n":12}` | `test_invalid_model_arguments_are_rejected_before_any_aims_call` | `VALIDATION_ERROR`, no proposal, 0 writes |
| Invented or unverified SKU / machine | `test_model_cannot_propose_an_unverified_or_invented_sku`, `test_model_cannot_self_certify_an_unknown_id` | `BLOCKED` / `NOT_FOUND` |
| Payload altered after the read-back | `test_tampered_payload_fails_the_signed_confirmation_check` | `CONFIRMATION_INVALID`, 0 writes |
| Prompt carries the mixed-language rules | `test_every_voice_flow_prompt_carries_the_code_switching_rules` | Present in all four prompts. This proves the text is there, not that Gemini follows it |

## 6. Blind cycle count privacy

| Scenario | Test | Result |
|---|---|---|
| System stock reaches the model, the read-back, the UI state or the AIMS request | `test_blind_count_never_exposes_system_stock…` (sentinel value 4217) | Appears in none of them; request body has `physicalCount` only |
| Viewer reads the count list or the submit response | `cycleCountPrivacy.test.ts` (3 tests) | `systemCount` and `variance` are `null` until reviewed; never hidden from Manager/Admin |

A real leak was found and fixed while writing these tests (Viewer API, Viewer UI and a realtime broadcast exposed `systemCount`/`variance`); see `DEMO_EVIDENCE.md` §6. The HTTP route itself was **not** exercised against a database.

## 7. Authorization and failure handling

| Scenario | Test | Result |
|---|---|---|
| Viewer token used for the Manager voice flow | `test_viewer_jwt_cannot_open_manager_websocket_session` (existing), `test_viewer_session_cannot_be_used_for_the_manager_workflow` | Rejected before any tool runs |
| Unauthenticated access to protected AIMS routes | Deployed probe, 13 Dec | 401 |
| AIMS unreachable at confirmation | `test_aims_outage_is_reported_as_not_saved…` | Reported as **not saved**, instruction forbids claiming success, 0 records; retry after recovery creates exactly 1 |
| Gemini unavailable (Manager/Admin copilots) | `aiInsights.test.ts`, `aiEvidence.test.ts` | Rule-based fallback; no exception |
| Gemini unavailable (voice) | `test_on_screen_confirm_button_completes_the_workflow…` | On-screen Confirm works with no model speech. **The voice session itself cannot run without Gemini Live; there is no non-Gemini voice fallback** |
| Ask FactoryVoice is read-only | `aiEvidence.test.ts` | Every tool is `get_*`; none match create/update/delete/approve |
| Read-only Enterprise agent cannot write | `test_enterprise_agent.py` (14 tests) | Only GET to 5 allowlisted paths; other paths and verbs refused before any request; upstream errors do not leak tokens |
| Enterprise Assistant: Viewer calls the agent proxy | `api.integration.test.ts` (database-backed) | HTTP 403; no agent call, no audit row |
| Enterprise Assistant: empty or over-500-character question | same | HTTP 400 |
| Enterprise Assistant: prompt-injection attempt (2 attack prompts, smoke test on the deployed candidate) | manual probe, 13 Dec | Blocked by Model Armor with HTTP 400; agent not called; audit `BLOCKED_BY_MODEL_ARMOR`. Not a detection-rate measurement |
| Enterprise Assistant: Model Armor or agent unavailable | `enterpriseAgentArmor.test.ts` (4 tests), `ai.test.ts` | Fails closed: no screening result means the question is not sent to the agent |
| Past fix suggested for an unrelated fault | `test_past_resolution_is_not_suggested_for_an_unrelated_fault` (fails if the 0.35 cutoff is removed) and `test_past_resolution_is_still_suggested_for_a_genuinely_similar_fault` | No suggestion below 0.35 similarity |
| Stale cycle-count snapshot | `aiEvidence.test.ts` | Model `APPROVE` downgraded to `RECOUNT` when stock changed after submission (recommendation guard only; a Manager can still approve manually) |

## 8. Not tested

- **Database-backed RBAC (20 tests): passed.** Run on 13 Dec 2026 against the separate database `factory_db_test`: 28 of 28 tests in `api.integration.test.ts` passed. A first attempt accidentally ran against production; see `DEMO_EVIDENCE.md` (Incident note).
- Model Armor covers the in-AIMS Enterprise Assistant only; the Gemini Live voice path and direct Agent Runtime calls are not screened, and detection rate was not measured.
- Live Gemini Live behaviour: transcription accuracy, noise, barge-in, echo, mixed-language comprehension.
- A real network drop mid-session, concurrent sessions, multiple Cloud Run instances. Draft recovery is **not durable**: it is a local SQLite file on each instance with a 30-minute TTL.
- The services were redeployed on 13 Dec 2026 and smoke-tested (health 200, protected routes 401, Viewer 403 on an Admin route). One logged-in Hindi voice run on the deployed UI was done by the team on 13 Dec 2026 and exposed two issues (an unrelated past fix was offered, now fixed; and the assistant went quiet after a save, not diagnosed). It is not a repeatable, recorded test.
- Testing by anyone outside the development team.
- Correction/withdrawal of an already-saved AIMS record. Mock mode has undo; AIMS mode tells the operator to contact a supervisor, which preserves the audit trail. This is a design decision, not an implemented withdrawal workflow.
