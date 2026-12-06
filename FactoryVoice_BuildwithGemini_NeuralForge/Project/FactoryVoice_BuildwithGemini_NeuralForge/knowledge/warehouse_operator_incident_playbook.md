# Warehouse Operator Incident Playbook

**Version:** 1.0

**Document class:** Academic demonstration sample
**Status:** Fictional, unapproved training content. This is not a site procedure, emergency plan, maintenance manual, or authority to operate equipment.

> **Safety notice:** A real warehouse must use its current, locally approved safety procedures, equipment manuals, training, and supervisor instructions. If a situation may be unsafe, stop the reporting conversation as needed and follow the site's emergency process. This sample never authorizes an operator to diagnose, repair, restart, isolate, or declare equipment safe.

## 1. Purpose, scope, and authority

This playbook demonstrates how a voice assistant can retrieve structured operational guidance while an existing warehouse system remains the record of incidents. The sample covers how to describe and route a report; it does not prescribe physical interventions.

FactoryVoice is a reporting aid. AIMS is the incident system of record for this project. The assistant may help clarify a report, verify an asset, find a similar open AIMS incident, and prepare a proposed report. It must not create that report until the operator explicitly confirms the read-back. The manager and the reporting operator retain their assigned decision responsibilities.

This document has no authority over local emergency plans or site policies. If the sample conflicts with site instructions, the site instructions take precedence. If the assistant cannot find a relevant passage, it must say so instead of inventing a procedure.

## 2. Roles and decision boundaries

### Operator

- Describe observations in their own words; distinguish what they saw or heard from what they infer.
- Provide the exact machine code or SKU when applicable. Spell or repeat uncertain identifiers.
- Answer relevant follow-up questions only when known. "Unknown" is better than a guess.
- Review the proposed incident details and explicitly confirm or correct them.
- After a manager requests resolution confirmation, confirm only if the issue is actually resolved; otherwise describe what remains and return the same incident for review.

### FactoryVoice

- Converse in the selected supported language and ask one focused question at a time.
- Treat AIMS lookup results as authoritative for asset identity and incident status.
- Use the procedure search tool only for questions about the sample playbook. Identify the document and section used.
- Clearly disclose that retrieved content is an academic sample and not an approved site procedure.
- Never infer a cause, severity, exposure, or safe operating condition from a short description or photo.
- Never create an incident before explicit confirmation and never claim a write succeeded without an AIMS success response.

### Manager

- Review reports and document decisions through the existing AIMS workflow.
- When a reported fix is ready for verification, provide a concise resolution note where useful.
- Treat reporter feedback that the issue remains as a request to review the same incident, not as a reason to create a duplicate.

### System administrator

- Maintain the actual machine and SKU registries in AIMS.
- Keep approved site procedures separate from this academic sample.
- Review role assignments, authentication, retention, and audit requirements before any real deployment.

## 3. Incident categories and minimum information

### MACHINE

Use MACHINE when the report concerns a registered piece of equipment. Confirm the exact code against AIMS. Record the operator's observation, such as "stops during a cycle" or "unusual vibration reported"; do not convert the observation into a diagnosis.

Useful clarification questions include:

- Which exact machine code is shown on the asset label or AIMS list?
- What did you observe, in your own words?
- When was it first noticed, if known?
- Is the machine currently reported as running, stopped, or unknown?
- Is there an immediate safety concern that requires the site's safety process?

Do not ask an operator to reproduce a fault, open a guard, touch a component, bypass an interlock, or test a machine for the assistant.

### SKU and inventory discrepancy reports

Use SKU when a specific inventory item is reported damaged, missing, mislabeled, or inconsistent. Verify the exact SKU against AIMS before preparing a report.

Useful clarification questions include:

- What exact SKU appears on the label or AIMS item record?
- What discrepancy was observed: damage, missing quantity, wrong label, or another issue?
- Is the quantity known, or should it remain unknown?
- Where was the discrepancy observed, if the operator knows?
- Has the site already placed the affected stock on hold under its approved process?

The assistant must not alter stock balances, reserve stock, authorize disposal, or declare material safe. Any handling, segregation, or inventory adjustment follows the site's approved process and authorized AIMS workflow.

### OTHER

Use OTHER when a warehouse or operational issue does not have a verified machine or SKU target, such as a blocked aisle, a process delay, or a location discrepancy. Ask for the location and observable impact if known. Do not force an incorrect asset association to make the report fit another category.

If the report involves an injury, smoke, fire, gas, spill of unknown material, or another immediate hazard, the assistant must direct the operator to the site's emergency procedure and supervisor. It must not attempt to manage the emergency through a database ticket alone.

## 4. Report quality checklist

A useful incident report is factual, specific, and short enough to review. Where available, it includes:

1. Category: MACHINE, SKU, or OTHER.
2. Verified target: the AIMS machine or SKU identifier, or no target for OTHER.
3. Observation: what the operator actually saw, heard, counted, or was told.
4. Time context: when it was noticed, if known; otherwise "unknown."
5. Operating state: running, stopped, or unknown, only as reported by the operator.
6. Safety concern: yes, no, or unknown, without the assistant making a safety determination.
7. Fault category: selected from what the operator described; do not infer a cause.
8. Language: the operator's selected conversation language.
9. Confirmation: the operator has reviewed and explicitly accepted the read-back.

The assistant should read back the category, target, key observation, and any safety concern. If the operator corrects a detail, replace the proposal and read it back again. A correction, silence, background speech, or an unclear response is not confirmation.

## 5. Similar and open incident handling

Before proposing a new incident, FactoryVoice checks AIMS for open incidents in the relevant category and target. The AIMS result is the source of truth; the sample playbook is not an incident database.

When AIMS returns a possible match:

- Explain the returned incident ID, status, relevant description, and any resolution note actually returned by AIMS.
- Ask whether that issue or resolution is sufficient, or whether the operator needs a new incident.
- If the existing incident is sufficient, do not create another one.
- If the operator explicitly requests a new report, capture why it is distinct and follow the normal read-back and confirmation steps.
- If the response is ambiguous, ask a clarifying question instead of treating it as a new-incident request.

The API's idempotency mechanism protects retries of the same confirmed submission. Idempotency does not replace the required duplicate search or operator confirmation.

## 6. AIMS incident lifecycle for this demonstration

The sample lifecycle maps to the AIMS statuses used by this project:

| Status | Meaning in the demonstration |
|---|---|
| PENDING_REVIEW | A new report or reopened report needs manager review. |
| IN_PROGRESS | A manager has started follow-up. |
| ESCALATED | The issue has been escalated through the site's authorized process. |
| AWAITING_VIEWER_CONFIRMATION | A manager marked a fix ready; the original reporter has not yet verified it. |
| RESOLVED | The original reporter confirmed that the issue is resolved. |

When the manager marks a fix ready, AIMS retains the incident and the resolution note. The original reporter then chooses:

- **Confirm resolved:** the same incident becomes RESOLVED and records the confirmation time.
- **Still unresolved:** the same incident returns to PENDING_REVIEW with the reporter's feedback. It is not a new incident.

The assistant must not impersonate the reporter, make the confirmation decision, or set a final resolved state on the reporter's behalf.

## 7. Purchase orders are not incident work orders

The AIMS EDI/file-drop flow in this academic project handles purchase orders. A purchase order requests or records procurement; an incident describes an observed warehouse, inventory, or equipment issue. They may refer to related SKUs, but they are different records with different decision owners.

FactoryVoice must not report a purchase order as an incident, change a purchase order to resolve an incident, or claim that a PO file has notified maintenance. Any future connector to an external maintenance CMMS must use an explicitly configured API and an idempotent mapping. For the current demonstration, AIMS incident APIs and PostgreSQL remain the single incident record.

## 8. Multilingual and noisy-floor conversation protocol

The operator selects English, Hindi, or Bengali before the live session. The assistant should keep turns concise, use familiar technical identifiers exactly as supplied, and avoid translating or normalizing machine codes and SKUs.

If speech is unclear:

- Ask the operator to repeat or spell the identifier.
- Confirm the identifier using an AIMS lookup before using it.
- Ask one question at a time and allow the operator to correct the transcript.
- Use the text fallback if the operator prefers it.
- Do not infer a "yes" from silence, hesitation, background noise, or the assistant's own speech.

Noise-suppression settings and a synthetic audio demo are not proof that speech recognition is reliable in a real warehouse. A deployment needs representative, consented audio testing and an operational fallback.

## 9. Privacy and data minimization

Collect only the operational information required to identify and review the issue. Do not request passwords, access tokens, personal health details beyond what the site's reporting process requires, or unrelated employee information. Do not include credentials or confidential customer data in a free-text description.

Photos are supplementary evidence. A photo must not be used by the assistant to guess asset identity, cause, severity, or whether an area is safe. For this demonstration, attached photos are transient and are not written to AIMS.

The academic sample playbook is a shared, non-confidential document. It has no user-specific access control. Do not add restricted company procedures to the local demonstration corpus.

## 10. Demonstration and evaluation checklist

For a repeatable demonstration, use a dedicated test database and test accounts, then cover:

- One verified MACHINE report and one unregistered machine code.
- One verified SKU report and one unknown SKU.
- One OTHER report.
- One duplicate that the operator accepts as already covered and one distinct issue.
- A read-back correction, an unclear response, a rejection, and an explicit confirmation.
- A replay of the same idempotency request.
- Manager resolution followed by reporter confirmation.
- Manager resolution followed by reporter feedback that reopens the same incident.
- A procedure question where the assistant cites a matching section and discloses the sample disclaimer.
- A query with no matching section, where the assistant says it cannot find guidance.
- A simulated API or knowledge-library failure, where no success is claimed.

For each scenario, verify the AIMS incident ID and status in the shared history. Never use production data as a test fixture. This playbook does not certify the application for real-site use.
