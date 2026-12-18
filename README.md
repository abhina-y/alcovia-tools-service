# Alcovia tool service

Node 24+ with no external dependencies.

## Deployment

Live API tool catalog: [https://alcovia-tools-api-abhinay.onrender.com/tools](https://alcovia-tools-api-abhinay.onrender.com/tools)

Repository: [https://github.com/abhina-y/alcovia-tools-service](https://github.com/abhina-y/alcovia-tools-service)

The live service is deployed on Render. Open the tool catalog link in a browser to view all eight model-facing tool definitions. Tool calls themselves require `POST` requests.

```sh
npm start
# service listens at http://localhost:3000 (set PORT to override)
npm test
```

`POST /tools/<tool_name>` implements the eight tools in the brief; `GET /tools` gives model-facing descriptions and argument schemas; `POST /reset` reloads the JSON fixtures and empties `actions_log.jsonl`.

## API reference

`GET /tools` is the only endpoint intended to open directly in a browser. It returns the tool names, model-facing descriptions, and JSON argument schemas.

All endpoints below require a `POST` request and should be called with Postman, Thunder Client, curl, or another HTTP client. Opening one directly in a browser sends a `GET` request and correctly returns `Endpoint not found`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/tools/list_students` | List students the authenticated caller can access. |
| `POST` | `/tools/get_roadmap` | Get a permitted student's roadmap. |
| `POST` | `/tools/list_sessions` | List a permitted student's upcoming or past sessions. |
| `POST` | `/tools/get_progress` | Get a permitted student's progress entries. |
| `POST` | `/tools/search_faqs` | Search FAQs available to the caller. |
| `POST` | `/tools/reschedule_session` | Reschedule an eligible future session. |
| `POST` | `/tools/escalate_to_coach` | Create a coach escalation task. |
| `POST` | `/tools/log_feedback` | Record feedback or a complaint. |
| `POST` | `/reset` | Restore the source dataset and clear the action log. |

Every tool call uses this envelope:

```json
{
  "caller_id": "ST001",
  "role": "teen",
  "args": {}
}
```

The service treats the supplied `data/meta.json` time as the clock. It enforces caller identity and role before every read/action; only safe, documented fields are returned (never contact data, coach-only notes, or log authors). Upcoming/past sessions are determined from that fixed time and are sorted chronologically. Progress accepts only valid ISO query dates, but correctly sorts the one unambiguous `DD/MM/YYYY` source value.

Data decisions: FAQ records with the same question are versions, so only the newest is searchable; `internal` FAQs are coach-only. The identical duplicate `S057` is treated as one source record, while conflicting duplicate session records would return `needs_clarification`. `ST015` has no roadmap, so it returns `not_found`. Rescheduling uses the current FAQ policy (newest revision: 12-hour notice and three changes per calendar month), requires an upcoming scheduled session and a timezone-qualified ISO time. Actions are appended to `actions_log.jsonl` and are visible immediately.
