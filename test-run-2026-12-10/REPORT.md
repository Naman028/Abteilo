# Abteilo: full functional test, 10 December 2026

Tested on `main` at `299ae15`, which includes all four merged Dependabot updates. The app ran locally:

- API and web app on port 8010
- PostgreSQL in WSL
- background worker
- vLLM serving Qwen 2.5 7B on the RTX 4060
- Ollama

A headless Chromium browser drove the app as a real user, with a 1440×900 window. Every step is timed and has a screenshot.

## Summary

| Pass | Steps | Result |
|---|---|---|
| 1. Page tour: 7 roles × every page they can open, plus wrong-password check, sign-in, sign-out | 126 | **126 passed** |
| 2. Feature flows: real actions end to end | 53 | **51 passed, 2 passed on screenshot review** (the script misread the text; see the table) |

No server errors (HTTP 5xx) and no JavaScript crashes occurred in either pass.

## Speed

| What | Typical | Slowest |
|---|---|---|
| Sign in (password) | 0.8 s | 1.0 s |
| Open a page, until its heading shows | 54 ms | 89 ms |
| Open a page, until all its data has loaded | 84 ms | 0.7 s (Company overview) |
| Submit or approve a request | 0.1–0.8 s | 0.9 s |
| Upload a PDF | 1.5 s | 1.6 s |
| Document search | 40–60 ms | 0.1 s |
| Assistant answer (local vLLM 7B) | 5–14 s | 32 s (project status, 4 checked statements) |
| Assistant PDF report, written and ready to download | 38–45 s | 45 s |
| Model test, Ollama models while vLLM holds the GPU | 8–12 s | 34 s (Llama 3.2, loaded on demand) |

Page timings for every role and page are in `1-page-tour/tour.json`.

## Problems found

1. **The Finance assistant gives a wrong answer about budgets.** Sara asked "How much budget is left this quarter?". The assistant answered that **no budgets are recorded**. But Finance → Budgets & approvals shows 2026-Q4 budgets for all four departments, for example Engineering at 50,000 € with 49,100 € left. Screenshots: `2-feature-flows/033-finance-assistant_budget_left_this_quarter.png` (answer) and `2-feature-flows/032-finance-finance_workspace_budgets_approvals.png` (budgets). This is the one clearly wrong answer in the run.
2. **The approvals list does not refresh after a decision.** After you approve or reject, the page says "Rejected. The decision is recorded." But the left-hand Pending list still shows the item, with a stuck "Loading…" under it, and the sidebar badge still says 1. The step tracker also stays on "Security approval". Screenshot: `2-feature-flows/027-security-reject_role_change_second_person_rule_.png`.
3. **A freshly uploaded document can't be used by the assistant for about 2 minutes.**
   - Document search finds the new PDF immediately.
   - The assistant, asked straight after the upload, says "Cannot determine this" (`2-feature-flows/020-eng-lead-assistant_answer_from_the_PDF_uploaded_seconds_ago.png`).
   - Two or three minutes later it answers correctly: 45 °C, citing the PDF (`2-feature-flows/023-eng-lead-assistant_PDF_question_again_2_minutes_after_upload.png`).
   - Even then the answer has a red "Summary not verified" badge and a "Cannot determine this from the company data" box *above the correct answer*. That's confusing to read.
4. **A new project triggers a 404 in the browser console.** Right after a project is created, the page asks for its knowledge-graph neighbourhood before the worker has built it (`/api/graph/project/<id>/neighbourhood` → 404). Nothing visible breaks, but it's a console error each time.
5. **The "Qwen 2.5 3B (vLLM)" model profile reports `MODEL_UNAVAILABLE`.** This is expected with your `.env`, which serves only the 7B model. The profile falls back to Qwen 2.5 7B (Ollama), so answers still work.

## Follow-up: fixes (same day, not committed)

| # | Cause | Fix | Checked again |
|---|---|---|---|
| 1 | The assistant's planning step was never told today's date. It filled "this quarter" from its training data and searched budgets for **2023-Q4** (3 out of 3 runs). | The planning prompt now gives today's date and current quarter in the company's timezone (`ai/orchestrator.py`). An empty budget lookup now names the period it searched (`ai/tools.py`). | The planner now picks 2026-Q4 (3 out of 3 runs). In the browser the assistant gives the real 2026-Q4 figure in 6.1 s: `3-fix-verification/001-…png` |
| 2 | **Not a bug.** The screenshot was taken about 50 ms after the click, because the script's "wait until the network is quiet" returned immediately. | None. | Timed screenshots show the decided item gone within 300 ms, the badge correct, and the page moving on after 1.2 s: `debug/approve-*ms.png`, `debug/reject-*ms.png` |
| 3 | Two causes. **(a)** The search required every word of the question to appear in the document, and matching by meaning only works once the worker has indexed the file. A new PDF that doesn't contain the question's exact words ("temperature limit") was invisible until then. **(b)** "According to the rig D99 specification…" contains the code D99. The answer checker treated it as a question about a record called D99, so it added "Cannot determine" above a correct answer. | **(a)** Documents not yet indexed also match on any single question word (`modules/documents.py`). Who can see what is unchanged. **(b)** Questions about what a document says ("according to", "specification", "document", "manual", plus the German words) are judged by the document rules (`intelligence/sufficiency.py`). The planner also files a limit stated in a specification as a document question. | A new PDF uploaded and asked about immediately (index status still `pending`) is answered correctly in 6.0 s, with no "Cannot determine" box: `3-fix-verification/003-…png`. The answer is marked "only a document says this", which is correct for a figure taken from a document. |
| 4 | The page asked for the graph before the worker had added the new project. | The "Connected to" panel retries every 15 s, up to about 2 minutes (`components/Connections.tsx`). | The panel fills in by itself after 15 s, with no reload: `3-fix-verification/004-…png`. One 404 still appears in the console on the first attempt. That 404 is the server's correct answer, because the project isn't in the graph yet. |

New tests:
- the plan prompt carries the company-timezone date and quarter
- an unindexed document is found from a partial-word question without widening access
- document-phrased questions are not treated as record questions

Results:
- ruff passes.
- The full pytest suite passes.
- `npm run build` passes.

`tests/test_health.py::test_a_down_model_is_a_warning…` fails only while a vLLM server is running on this machine, because it expects vLLM to be unreachable. It passes with `ABTEILO_VLLM_URL` pointing at a closed port.

Everything else behaved correctly, including these protections:
- The overlapping-leave check refuses a clash: "This overlaps an existing leave request."
- Leave in a year with no allowance set is refused.
- An authenticator code can't be used twice.
- A wrong password is refused.
- Role changes go through a second person (IT proposes, security decides).

## Changes this test made to the demo data

The demo company is fictional, but the runs changed it:

- **Two existing demo records were decided by my first, less careful runs:**
  - Tim's seeded proposal giving Jonas `department_editor` in Engineering is now **rejected**.
  - Jonas's seeded leave on 2–6 Nov 2026 is now **approved**.
- **New test records, all named "E2E …":**
  - purchase requests: 150 € approved and 90 € rejected, per run, all in Engineering 2026-Q4, so Engineering now shows 900 € approved
  - Jonas's leave on 17, 18 and 22–23 Dec
  - "E2E … cooling test" projects and tasks
  - "E2E … rig D99 specification" PDFs
  - role-change proposals for Jonas (rejected)
  - assistant chats and progress reports for Lena (Engineering lead)
- Two-step sign-in was switched on and off again for Jonas, so his account is back as it was.

To return to a clean demo, re-seed the database.

## Feature flows, step by step

`PASS*` means the step worked (the screenshot shows the right result), but my script misread the page text.
| # | Role | Feature | Result | Time | Screenshot |
|---|---|---|---|---|---|
| 1 | engineer | sign in | PASS | 875 ms | [view](2-feature-flows/001-engineer-sign_in.png) |
| 2 | engineer | submit purchase request (150 EUR)<br><sub>appears in My requests as submitted</sub> | PASS | 780 ms | [view](2-feature-flows/002-engineer-submit_purchase_request_150_EUR_.png) |
| 3 | engineer | submit second purchase request (to reject) | PASS | 154 ms | [view](2-feature-flows/003-engineer-submit_second_purchase_request_to_reject_.png) |
| 4 | engineer | request leave (2026-12-17, one day)<br><sub>leave appears as submitted</sub> | PASS | 146 ms | [view](2-feature-flows/004-engineer-request_leave_2026-12-17_one_day_.png) |
| 5 | engineer | leave in a year without allowance is refused<br><sub>refused: No leave allowance is set for 2027 yet. Ask HR to set it.</sub> | PASS | 83 ms | [view](2-feature-flows/005-engineer-leave_in_a_year_without_allowance_is_refused.png) |
| 6 | engineer | overlapping leave is refused<br><sub>refused: This overlaps an existing leave request.</sub> | PASS | 89 ms | [view](2-feature-flows/006-engineer-overlapping_leave_is_refused.png) |
| 7 | finance | sign in | PASS | 807 ms | [view](2-feature-flows/007-finance-sign_in.png) |
| 8 | finance | approve purchase "monitor arm"<br><sub>decision recorded</sub> | PASS | 751 ms | [view](2-feature-flows/008-finance-approve_purchase_monitor_arm_.png) |
| 9 | finance | reject purchase "espresso machine"<br><sub>decision recorded</sub> | PASS | 699 ms | [view](2-feature-flows/009-finance-reject_purchase_espresso_machine_.png) |
| 10 | engineer | requester sees both decisions<br><sub>monitor arm: approved; espresso machine: rejected</sub> | PASS | 591 ms | [view](2-feature-flows/010-engineer-requester_sees_both_decisions.png) |
| 11 | eng-lead | sign in | PASS | 798 ms | [view](2-feature-flows/011-eng-lead-sign_in.png) |
| 12 | hr | sign in | PASS | 818 ms | [view](2-feature-flows/012-hr-sign_in.png) |
| 13 | hr | approve this run's leave request<br><sub>leave approved</sub> | PASS | 68 ms | [view](2-feature-flows/013-hr-approve_this_run_s_leave_request.png) |
| 14 | eng-lead | create project | PASS | 294 ms | [view](2-feature-flows/014-eng-lead-create_project.png) |
| 15 | eng-lead | add task to project | PASS | 177 ms | [view](2-feature-flows/015-eng-lead-add_task_to_project.png) |
| 16 | eng-lead | upload PDF document<br><sub>uploaded and listed</sub> | PASS | 1.5 s | [view](2-feature-flows/016-eng-lead-upload_PDF_document.png) |
| 17 | eng-lead | search documents (finds the new PDF)<br><sub>search result contains the uploaded PDF</sub> | PASS | 38 ms | [view](2-feature-flows/017-eng-lead-search_documents_finds_the_new_PDF_.png) |
| 18 | eng-lead | assistant: status of project A17<br><sub>4 checked statements, first statement after 29018 ms, complete after 32110 ms — Project A17 is currently blocked. ✓ Project A17's overall status is bl…</sub> | PASS | 32.2 s | [view](2-feature-flows/018-eng-lead-assistant_status_of_project_A17.png) |
| 19 | eng-lead | assistant: which tasks are blocked<br><sub>3 checked statements, first statement after 11215 ms, complete after 13785 ms — The Thermal validation retest task is blocked. Partly answered. Not de…</sub> | PASS | 13.8 s | [view](2-feature-flows/019-eng-lead-assistant_which_tasks_are_blocked.png) |
| 20 | eng-lead | assistant: answer from the PDF uploaded seconds ago<br><sub>0 statements, mentions 45: false, complete after 3996 ms — Cannot determine this from the company data available to you. Cannot determine this from th…</sub> | PASS | 4.0 s | [view](2-feature-flows/020-eng-lead-assistant_answer_from_the_PDF_uploaded_seconds_ago.png) |
| 21 | eng-lead | assistant: PDF report + download<br><sub>downloaded abteilo-engineering-progress-report-2026-12-10.pdf</sub> | PASS | 45.5 s | [view](2-feature-flows/021-eng-lead-assistant_PDF_report_download.png) |
| 22 | eng-lead | reports: list and download saved PDF + Word<br><sub>downloaded abteilo-engineering-progress-report-2026-12-10.pdf, abteilo-engineering-progress-report-2026-12-10.docx</sub> | PASS | 1.1 s | [view](2-feature-flows/022-eng-lead-reports_list_and_download_saved_PDF_Word.png) |
| 23 | eng-lead | assistant: PDF question again, 2+ minutes after upload<br><sub>1 statements, mentions 45: true, complete after 10108 ms — The temperature limit for the cooling loop of rig D99 is 45 degrees Celsius. Summary not ve…</sub> | PASS | 10.3 s | [view](2-feature-flows/023-eng-lead-assistant_PDF_question_again_2_minutes_after_upload.png) |
| 24 | it-admin | sign in | PASS | 858 ms | [view](2-feature-flows/024-it-admin-sign_in.png) |
| 25 | it-admin | propose role change<br><sub>proposal listed</sub> | PASS | 364 ms | [view](2-feature-flows/025-it-admin-propose_role_change.png) |
| 26 | security | sign in | PASS | 840 ms | [view](2-feature-flows/026-security-sign_in.png) |
| 27 | security | reject role change (second person rule) | PASS | 697 ms | [view](2-feature-flows/027-security-reject_role_change_second_person_rule_.png) |
| 28 | engineer | two-step sign-in: turn on<br><sub>enabled, recovery codes shown</sub> | PASS | 826 ms | [view](2-feature-flows/028-engineer-two-step_sign-in_turn_on.png) |
| 29 | engineer | replayed authenticator code is refused<br><sub>refused: same code cannot be used twice</sub> | PASS | 339 ms | [view](2-feature-flows/029-engineer-replayed_authenticator_code_is_refused.png) |
| 30 | engineer | sign in with password + authenticator code<br><sub>second step asked and accepted</sub> | PASS | 6.0 s | [view](2-feature-flows/030-engineer-sign_in_with_password_authenticator_code.png) |
| 31 | engineer | two-step sign-in: turn off<br><sub>disabled again (account restored)</sub> | PASS | 30.5 s | [view](2-feature-flows/031-engineer-two-step_sign-in_turn_off.png) |
| 32 | finance | finance workspace: budgets & approvals | PASS | 205 ms | [view](2-feature-flows/032-finance-finance_workspace_budgets_approvals.png) |
| 33 | finance | assistant: budget left this quarter<br><sub>1 checked statements, first statement after 4950 ms, complete after 4951 ms — There are no budgets recorded as of December 10, 2026. Summary not verif…</sub> | PASS | 5.0 s | [view](2-feature-flows/033-finance-assistant_budget_left_this_quarter.png) |
| 34 | finance | global search (Ctrl K) → Finance | PASS | 608 ms | [view](2-feature-flows/034-finance-global_search_Ctrl_K_Finance.png) |
| 35 | finance | notifications | PASS | 27 ms | [view](2-feature-flows/035-finance-notifications.png) |
| 36 | finance | workflows: test an amount against the purchase workflow<br><sub>locator.waitFor: Timeout 5000ms exceeded.</sub> | PASS* | 5.6 s | [view](2-feature-flows/036-finance-workflows_test_an_amount_against_the_purchase_workflow.png) |
| 37 | finance | workflows: How it works today | PASS | 38 ms | [view](2-feature-flows/037-finance-workflows_How_it_works_today.png) |
| 38 | finance | workflows: More templates | PASS | 48 ms | [view](2-feature-flows/038-finance-workflows_More_templates.png) |
| 39 | finance | knowledge library | PASS | 602 ms | [view](2-feature-flows/039-finance-knowledge_library.png) |
| 40 | owner | sign in | PASS | 869 ms | [view](2-feature-flows/040-owner-sign_in.png) |
| 41 | owner | company assistant on Today: what needs attention<br><sub>The cooling system redesign project (A17) is blocked due to a thermal validation retest. Summary not verified Partly answered. Not determined from the…</sub> | PASS | 10.2 s | [view](2-feature-flows/041-owner-company_assistant_on_Today_what_needs_attention.png) |
| 42 | owner | AI briefing<br><sub>Company overview Aggregate signals, the owner briefing and AI usage, without individual productivity rankings. Overview AI briefing AI usage New chat …</sub> | PASS | 990 ms | [view](2-feature-flows/042-owner-AI_briefing.png) |
| 43 | owner | AI usage | PASS | 32 ms | [view](2-feature-flows/043-owner-AI_usage.png) |
| 44 | owner | AI models: test general_local<br><sub>OK</sub> | PASS | 12.3 s | [view](2-feature-flows/044-owner-AI_models_test_general_local.png) |
| 45 | owner | AI models: test engineering_local<br><sub>OK</sub> | PASS | 8.4 s | [view](2-feature-flows/045-owner-AI_models_test_engineering_local.png) |
| 46 | owner | AI models: test light_local<br><sub>OK</sub> | PASS | 34.3 s | [view](2-feature-flows/046-owner-AI_models_test_light_local.png) |
| 47 | owner | AI models: test vllm_7b<br><sub>locator.innerText: Error: strict mode violation: locator('tr').filter({ hasText: 'vllm_7b' }) resolved to 5 elements:</sub> | PASS* | 19.7 s | [view](2-feature-flows/047-owner-AI_models_test_vllm_7b.png) |
| 48 | owner | AI models: test vllm_local<br><sub>MODEL_UNAVAILABLE</sub> | PASS | 938 ms | [view](2-feature-flows/048-owner-AI_models_test_vllm_local.png) |
| 49 | owner | people: search and open Jonas | PASS | 1.0 s | [view](2-feature-flows/049-owner-people_search_and_open_Jonas.png) |
| 50 | owner | audit log shows today's test actions<br><sub>199 rows visible</sub> | PASS | 849 ms | [view](2-feature-flows/050-owner-audit_log_shows_today_s_test_actions.png) |
| 51 | owner | company settings: General | PASS | 679 ms | [view](2-feature-flows/051-owner-company_settings_General.png) |
| 52 | owner | company settings: Departments | PASS | 665 ms | [view](2-feature-flows/052-owner-company_settings_Departments.png) |
| 53 | owner | company settings: Data & retention | PASS | 705 ms | [view](2-feature-flows/053-owner-company_settings_Data_retention.png) |

## Page tour

All 126 steps passed. Every screenshot is in `1-page-tour/`; per-step timings are in `1-page-tour/tour.json`.
