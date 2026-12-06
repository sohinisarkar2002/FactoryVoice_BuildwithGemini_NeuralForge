# FactoryVoice — Voice-Driven Industrial Workflow Automation

**Build with Gemini | NeuralForge**

FactoryVoice is a voice-driven workflow automation solution designed for manufacturing and industrial environments. It enables shop-floor operators to report incidents and initiate supported operational workflows through natural, multilingual voice interactions.

The solution combines conversational AI, backend workflow automation, validation safeguards, and human approval mechanisms. FactoryVoice is integrated into the **Automated Inventory Management System (AIMS)**, where its functionality is accessible through the Viewer Dashboard under **Incident Reports** and **Return Requests**.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Repository Structure](#repository-structure)
- [Architecture](#architecture)
- [Core Capabilities](#core-capabilities)
- [Voice-to-Action Workflow](#voice-to-action-workflow)
- [AIMS Dashboard Integration](#aims-dashboard-integration)
- [Safety and Reliability](#safety-and-reliability)
- [Technology Stack](#technology-stack)
- [Local Development Setup](#local-development-setup)
- [Configuration](#configuration)
- [Testing and Validation](#testing-and-validation)
- [Current Limitations](#current-limitations)
- [Future Enhancements](#future-enhancements)
- [Security Considerations](#security-considerations)

---

## Project Overview

Manufacturing environments frequently rely on manual reporting, repetitive data entry, and fragmented operational workflows. These processes can delay incident reporting, introduce data-entry errors, and make it harder to maintain visibility into operational activities.

FactoryVoice addresses this problem by providing a voice-driven interface through which operators can communicate operational issues and initiate supported actions.

Instead of requiring operators to navigate multiple forms and manually enter every detail, FactoryVoice processes natural-language input, extracts relevant information, validates the request, and coordinates the corresponding backend workflow.

### Primary Objectives

- Enable natural-language, multilingual interaction for manufacturing operators.
- Convert voice-based reports into structured operational information.
- Automate supported incident and return-request workflows.
- Reduce repetitive manual data entry.
- Prevent duplicate or unintended backend operations.
- Introduce confirmation and human approval before sensitive actions.
- Maintain operational visibility through the AIMS Viewer Dashboard.

### Application Components

The repository contains two connected application components:

| Component | Responsibility |
|---|---|
| FactoryVoice | Voice interaction, request processing, workflow orchestration, validation, and backend actions |
| AIMS | Inventory management application and operational dashboard |
| AIMS Viewer Dashboard | User-facing interface for incident reports, return requests, and incident-history analytics |
| Google Cloud infrastructure | Hosting and managed services used by the application |

---

## Repository Structure

The repository contains the following primary application directories:

```text
FactoryVoice_BuildwithGemini_NeuralForge/
│
├── Automated_INV_Mgmt_System/
│   └── fullstack-app/
│       ├── client/
│       └── server/
│
├── FactoryVoice_BuildwithGemini_NeuralForge/
│   └── Python-based FactoryVoice implementation
│
├── .gitignore
└── README.md
```

> Note: The directory structure above describes the repository's main application components. Refer to the individual project directories for their complete source files, service modules, configuration, and dependency manifests.

### 1. FactoryVoice

The Python-based application implements the voice-driven workflow and its supporting backend capabilities.

Its responsibilities include:

- Processing operator voice input.
- Supporting multilingual conversations.
- Extracting structured operational information.
- Classifying incidents and supported requests.
- Validating the information required for an action.
- Checking for duplicate operations.
- Coordinating backend and CMMS-related actions.
- Handling exceptions and unsuccessful operations.
- Requesting confirmation and human approval where required.

### 2. Automated Inventory Management System (AIMS)

The AIMS application provides the operational interface and supporting inventory-management functionality.

It includes:

- Frontend dashboard functionality.
- Backend application services.
- API-based communication between the client and server.
- PostgreSQL database integration.
- Viewer Dashboard integration with FactoryVoice.

---

## Architecture

FactoryVoice follows a voice-to-action architecture in which conversational input is transformed into structured and validated operational workflows.

### High-Level Architecture

```mermaid
flowchart TD
    A["Manufacturing Operator"] --> B["AIMS Viewer Dashboard"]
    B --> C["FactoryVoice Integration"]
    C --> D["Voice Interaction Layer"]
    D --> E["Gemini Live / AI Processing"]
    E --> F["Intent and Entity Extraction"]
    F --> G["Validation and Classification"]
    G --> H["Duplicate Detection and Idempotency"]
    H --> I{"Confirmation Required?"}
    I -->|Yes| J["Operator Confirmation / Human Approval"]
    I -->|No| K["Authorized Workflow Execution"]
    J --> K
    K --> L["Backend / CMMS Actions"]
    L --> M["Workflow Result and Status"]
    M --> N["AIMS Dashboard"]
```

### Architectural Responsibilities

| Layer | Responsibility |
|---|---|
| User Interface | Provides access to FactoryVoice through the AIMS Viewer Dashboard |
| Voice Interaction | Handles the operator's conversational input |
| AI Processing | Interprets natural-language input and extracts relevant information |
| Workflow Processing | Classifies requests and coordinates the appropriate workflow |
| Validation | Checks required information and applicable business conditions |
| Reliability Controls | Handles duplicate detection, idempotency, and exceptions |
| Approval Layer | Supports operator confirmation and human handoff |
| Backend Integration | Executes supported business and CMMS-related actions |
| Dashboard and Analytics | Displays workflow information and incident history |

---

## Core Capabilities

### 1. Voice-Driven Interaction

FactoryVoice provides a conversational interface for operators to communicate manufacturing incidents and supported operational requests.

The system is designed to reduce dependency on manually filling out multiple operational forms.

### 2. Multilingual Interaction

The voice workflow supports multilingual interaction, allowing operators to communicate using supported languages rather than requiring every interaction to follow a single language format.

### 3. Incident Classification

The system processes operator input and extracts relevant incident information.

Depending on the request, this can include:

- Machine identifier.
- Incident description.
- Fault information.
- Severity.
- Relevant operational context.
- Operator-provided details.

The extracted information is used to structure the incident and support downstream workflow processing.

### 4. Backend and CMMS Workflow Integration

FactoryVoice connects conversational input to backend operational actions.

The workflow is designed to:

- Process structured requests.
- Validate relevant information.
- Coordinate supported backend actions.
- Return execution results.
- Expose relevant workflow information through AIMS.

### 5. Return Request Workflow

FactoryVoice is also integrated into the AIMS Viewer Dashboard's Return Requests area.

This provides an additional entry point for supported return-request workflows rather than limiting the integration to incident reporting.

### 6. Exception Handling

The workflow includes exception-handling mechanisms for unsuccessful processing and backend operations.

The objective is to avoid silently treating an unsuccessful operation as a completed action.

### 7. Human Approval and Handoff

Actions requiring additional authorization or confirmation can be routed through a human approval or handoff mechanism.

This helps maintain control over operational actions initiated through conversational input.

---

## Voice-to-Action Workflow

A typical interaction follows this sequence:

### Step 1 — Operator Input

The operator describes an incident or supported request using voice input.

Example:

> "Machine M-102 is overheating. Please report this issue."

### Step 2 — Voice and Language Processing

The voice interaction layer processes the incoming speech and supports the configured conversational AI workflow.

### Step 3 — Information Extraction

Relevant operational details are extracted from the conversation.

Example structured information:

```json
{
  "machine_id": "M-102",
  "incident_type": "Overheating",
  "description": "Machine reported to be overheating",
  "severity": "Pending classification",
  "request_type": "Incident Report"
}
```

The above is an illustrative payload. Actual field names and values depend on the implemented API contract and classification logic.

### Step 4 — Validation

The application validates the information required for the requested operation.

This helps prevent incomplete or invalid requests from proceeding directly to execution.

### Step 5 — Duplicate Detection

The workflow checks for duplicate operations and applies idempotency safeguards.

This reduces the risk of creating the same operational request multiple times because of repeated input, retries, or request reprocessing.

### Step 6 — Confirmation and Approval

Where required, the system requests operator confirmation or routes the action through the applicable human approval process.

### Step 7 — Backend Execution

After the necessary checks and approvals, the application executes the supported backend or CMMS-related action.

### Step 8 — Result and Dashboard Visibility

The workflow result is returned to the application.

Relevant incident information, classification, and the summary sent to AIMS are made available through the Viewer Dashboard.

---

## AIMS Dashboard Integration

FactoryVoice is integrated into the existing AIMS application rather than being exposed only as an independent voice interface.

### Integration Locations

**AIMS → Viewer Dashboard**

| Dashboard Section | FactoryVoice Integration |
|---|---|
| Incident Reports | Voice-driven incident reporting and incident information |
| Return Requests | Voice-driven entry point for supported return-request workflows |
| Incident History / Analytics | Read-only incident-history analytics |

### Incident Reports

The Incident Reports integration provides visibility into:

- Incident information.
- Incident classification.
- The summary sent to AIMS.
- Relevant workflow information.

This helps users understand what was interpreted from the operator's conversation and what information was passed to the AIMS application.

### Return Requests

FactoryVoice is integrated into the Return Requests section to support the corresponding operational request workflow.

### Incident History and Analytics

The dashboard includes read-only incident-history analytics.

This provides historical visibility without treating analytics access as permission to modify operational records.

---

## Safety and Reliability

Voice-driven automation must account for incomplete input, repeated requests, uncertain classification, and unintended actions.

FactoryVoice incorporates the following safeguards:

| Safeguard | Purpose |
|---|---|
| Input validation | Checks whether required operational information is available |
| Incident classification | Structures unformatted operator input |
| Duplicate detection | Identifies potentially repeated operations |
| Idempotency | Prevents duplicate execution during retries or repeated processing |
| Confirmation | Allows the operator to verify an action before execution |
| Human approval / handoff | Supports additional authorization for sensitive workflows |
| Exception handling | Handles unsuccessful requests and backend failures |
| Workflow visibility | Makes relevant processing results visible through AIMS |

These controls are intended to make the workflow safer and more predictable than directly executing backend operations from unverified conversational input.

---

## Technology Stack

The project combines a Python-based voice application with the existing AIMS full-stack application.

| Technology | Application Area |
|---|---|
| Python | FactoryVoice backend and workflow logic |
| Google Gemini | Conversational AI and voice-processing capabilities |
| Gemini Live API | Real-time voice interaction capabilities |
| FastAPI / WebSocket | Voice-service API and real-time communication components |
| JavaScript | AIMS frontend and supporting application functionality |
| React | AIMS user interface |
| Node.js / TypeScript | AIMS backend services |
| PostgreSQL | Relational database |
| Google Cloud | Cloud infrastructure and managed services |
| Cloud SQL | Managed PostgreSQL deployment for AIMS |

The exact dependencies and versions should be taken from the corresponding project manifests, such as `requirements.txt`, `package.json`, and lock files.

---

## Local Development Setup

The repository contains multiple application components and service entry points. Set up and run each component independently according to its own dependency manifest and startup configuration.

### Prerequisites

Install the tools required by the components you intend to run:

- Git
- Python 3.12 or a compatible version supported by the Python dependencies
- Node.js and npm
- PostgreSQL access or the configured Cloud SQL connection
- Google Cloud CLI, where required
- Google Gemini API access and credentials

### 1. Clone the Repository

```bash
git clone <YOUR_REPOSITORY_URL>

cd FactoryVoice_BuildwithGemini_NeuralForge
```

### 2. Set Up the FactoryVoice Python Environment

Navigate to the FactoryVoice project directory:

```bash
cd FactoryVoice_BuildwithGemini_NeuralForge
```

Create a virtual environment:

```bash
python -m venv .venv
```

Activate it.

**Windows PowerShell:**

```powershell
.\.venv\Scripts\Activate.ps1
```

**Linux / macOS:**

```bash
source .venv/bin/activate
```

Install the dependencies using the appropriate requirements file present in the service directory:

```bash
python -m pip install -r <path-to-requirements.txt>
```

Configure the required environment variables before starting the application.

> FactoryVoice contains multiple Python entry points. Use the actual application entry point and ASGI application object defined in the source code when starting the service. Do not assume that every `main.py` file starts the same component.

### 3. Set Up the AIMS Application

Navigate to the full-stack application:

```bash
cd Automated_INV_Mgmt_System/fullstack-app
```

Install the dependencies for the client and server using their respective `package.json` files.

For each Node.js application directory:

```bash
npm install
```

Use the scripts defined in the corresponding `package.json` to start the frontend and backend.

```bash
npm run
```

This lists the available scripts.

### 4. Database Configuration

The AIMS backend uses PostgreSQL.

For local development, configure the database connection using the environment variables expected by the backend configuration.

When using Google Cloud SQL, ensure that the instance is reachable from the development environment and that the database credentials and network access are configured correctly.

Do not commit database passwords, API keys, service-account credentials, or other secrets to the repository.

---

## Configuration

Create local environment files based on the configuration required by each service.

Typical configuration categories include:

| Configuration | Purpose |
|---|---|
| Gemini API credentials | Authentication for Gemini-based AI functionality |
| Voice-service configuration | Voice model and interaction settings |
| Backend service URL | Communication between FactoryVoice and AIMS |
| Database connection | PostgreSQL connectivity |
| Cloud configuration | Project, region, and applicable cloud resources |
| Application configuration | Ports, runtime settings, and environment-specific values |

The exact environment variable names must match the application's implementation.

Use an `.env.example` file to document required configuration keys without including real secret values.

Example template:

```env
# AI / Gemini
GEMINI_API_KEY=<YOUR_GEMINI_API_KEY>

# Application
APP_ENV=development

# Backend integration
AIMS_API_URL=<YOUR_AIMS_API_URL>

# Database
DATABASE_URL=<YOUR_DATABASE_CONNECTION_STRING>
```

This is a documentation template, not a guarantee that these exact variable names are used by every service. Confirm the names against the source code before configuring the environment.

---

## Testing and Validation

Automated testing is used to validate the application's workflow behavior and supporting logic.

### Latest Reported Test Status

**105 automated tests passed** in the latest reported full test run.

The test suite is intended to validate the implemented application behavior, including workflow processing and reliability safeguards.

### Important Validation Areas

| Area | Validation Objective |
|---|---|
| Voice workflow | Verify the processing of operator input |
| Classification | Check structured incident information |
| Validation | Verify required-field and request checks |
| Duplicate handling | Confirm duplicate detection behavior |
| Idempotency | Ensure repeated execution does not create duplicate actions |
| Exception handling | Verify failure paths |
| Approval workflow | Check confirmation and human handoff behavior |
| Dashboard integration | Verify information passed to and displayed by AIMS |

### Live Voice Testing

Live voice tests have been reported by the team.

However, repeatable test logs and measured results for recognition accuracy, multilingual accuracy, and background-noise resilience still need to be collected and documented.

### Latency

The current latency display is an approximate rolling per-session measurement.

It should not be interpreted as evidence of a guaranteed sub-second end-to-end response time.

For reliable benchmarking, capture timestamps across the complete request lifecycle, including:

- Speech input.
- AI processing.
- Information extraction.
- Validation.
- Backend execution.
- Response delivery.

---

## Current Limitations

The core voice-to-action workflow and AIMS integration have been implemented, but some areas still require additional evidence or environment-specific verification.

| Area | Current Status |
|---|---|
| Core voice-to-action workflow | Implemented |
| Multilingual interaction | Implemented |
| Incident classification | Implemented |
| Backend / CMMS workflow actions | Implemented |
| Confirmation and idempotency safeguards | Implemented |
| Exception handling | Implemented |
| Human approval / handoff | Implemented |
| Workflow visibility | Implemented |
| AIMS Viewer Dashboard integration | Implemented |
| Incident Reports integration | Implemented |
| Return Requests integration | Implemented |
| Incident-history analytics | Read-only implementation |
| Automated test suite | Latest reported run: 105 tests passed |
| Repeatable live voice test evidence | Pending |
| Measured language and noise accuracy | Pending |
| End-to-end latency benchmarking | Pending |
| ROI and unit-economics analysis | Pending real operational inputs |
| Live AIMS browser verification | Pending |
| Deployed Cloud SQL and migration verification | Pending |

### Knowledge Base / RAG

A separate retrieval-augmented generation (RAG) knowledge base is not currently a required component of the implemented workflow.

The current application focuses on voice-driven operational workflow automation, rather than document retrieval.

A knowledge base containing machine manuals, maintenance procedures, safety instructions, or troubleshooting documentation could be introduced as a future extension if a concrete use case requires it.

---

## Future Enhancements

Potential areas for further development include:

1. **Voice Benchmarking:** Build a repeatable evaluation suite for language recognition, intent classification, field extraction, and noisy-environment performance.

2. **Production Observability:** Capture structured logs, request identifiers, workflow status, failure reasons, and end-to-end latency.

3. **Operational Analytics:** Extend incident analytics with meaningful trends, machine-level breakdowns, severity distributions, and resolution metrics.

4. **Knowledge Retrieval:** Introduce retrieval over verified maintenance manuals and SOPs to support context-aware troubleshooting.

5. **ROI Measurement:** Evaluate time saved per workflow, reduction in manual data entry, and operating cost per interaction.

6. **Deployment Hardening:** Complete end-to-end verification of the AIMS integration, database migrations, credentials, and cloud deployment configuration.

---

## Security Considerations

The application handles operational requests that may initiate backend actions. Security and authorization should therefore be treated as core requirements.

Recommended practices:

- Never commit `.env` files or credentials.
- Use least-privilege access for service accounts.
- Keep API keys and database credentials in an appropriate secret-management system.
- Validate user input before performing backend operations.
- Require confirmation or approval where the operation demands it.
- Apply idempotency controls to prevent repeated execution.
- Avoid exposing database services to unrestricted public networks.
- Restrict read-only analytics access from write-capable operational workflows.
- Maintain audit records for important workflow actions.

---

## Project Status

FactoryVoice has progressed from a voice-interaction concept to an integrated workflow automation prototype within AIMS.

The current implementation focuses on connecting natural-language operator input to structured operational actions while preserving validation, confirmation, duplicate prevention, exception handling, and human oversight.

The remaining work is primarily focused on repeatable real-world performance evidence, operational cost measurements, and complete deployment verification.

---

## Team

**Project:** FactoryVoice — Build with Gemini  
**Team:** NeuralForge  
**Repository Owner:** `sohinisarkar2002`

---

## License

No open-source license is currently specified.

Unless a license is added to this repository, the project should be treated as proprietary and all rights reserved by its respective owner(s).
