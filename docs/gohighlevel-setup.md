# GoHighLevel items to create for live mode

Create these in the Fortress sub-account yourself. This app will not create the stage, the custom fields, or the workflow. Leave `GHL_MODE=mock` until the ids below are saved. Do not put the private integration token in the repo. When you are ready, set `GHL_PIT` and `GHL_LOCATION_ID=ozxZB5ggd8OVEMUDsG5r` on the host only.

Location: `ozxZB5ggd8OVEMUDsG5r`  
Pipeline: Field Management, id `SGVSTRxbNr26MyqYdkg2`  
Outbound number: `+18508601181` (850) 860-1181. Set `FORTRESS_FROM_NUMBER` if you need to override it.

## 1. In Progress stage

On pipeline Field Management, add a stage named **In Progress** between:

- Job Scheduled `b1efe1dd-7b72-441b-9515-1b61a2ab1b6a`
- Job Completed `ad029c37-f95f-4021-80f1-86dc47930139`

The stage id was not shown in the UI. If `GHL_IN_PROGRESS_STAGE_ID` is unset and the saved id is blank, startup calls `GET /opportunities/pipelines` and saves the stage whose name is **In Progress** on this pipeline. The sync page button **Look up stage and field ids** and `npm run ghl:lookup -w @serviceprolink/api` do the same read. Neither call creates a stage. Mock mode does not include that stage, so a mock lookup leaves the id blank.

You can still paste an id into `GHL_IN_PROGRESS_STAGE_ID` or the sync page. A saved id is not overwritten.

Starting a job moves the opportunity to that stage. Completing a job moves it to Job Completed, which is what fires the existing invoice and review workflows. The app does not send the review or the invoice itself.

## 2. Custom fields

These ten fields exist in the folder **Field App**, once on the contact and once on the opportunity. The key is the same on both models. GoHighLevel shows it as `contact.field_app_job_id` and `opportunity.field_app_job_id`. The ids are different and were not visible in the UI.

| Key | Name | Type | Written value |
| --- | --- | --- | --- |
| `field_app_job_id` | Field App Job Id | Single line text | Job number, such as `FT-1001` |
| `job_status` | Job Status | Single line text | `scheduled`, `en_route`, `in_progress`, `complete`, or `needs_attention` |
| `install_date` | Install Date | Single line text | `YYYY-MM-DD` in America/Chicago, or blank |
| `assigned_crew` | Assigned Crew | Single line text | Crew name, or blank |
| `job_photos_link` | Job Photos Link | Single line text | Share URL when photos exist |
| `completion_record_link` | Completion Record Link | Single line text | Same share URL when the job is completed |
| `total_crew_hours` | Total Crew Hours | Number | Hours from clock-in records |
| `job_area_type` | Job Area Type | Single line text | `garage`, `patio`, `pool_deck`, or `other` |
| `square_footage` | Square Footage | Number | Number, or blank |
| `job_completed_at` | Job Completed At | Single line text | ISO timestamp, or blank |

When an id is blank, startup and the lookup button call `GET /locations/{locationId}/customFields?model=contact` and the same path with `model=opportunity`, then match `fieldKey`. Contact ids and opportunity ids are stored separately. An id that is already saved is left alone. Until an id is known, that field is omitted from the live write. A contact note still gets the full snapshot.

`GHL_MODE=mock` does not call GoHighLevel. The lookup only reaches the Fortress sub-account when `GHL_MODE=live` and `GHL_PIT` plus `GHL_LOCATION_ID` are set on the host.

Webhook custom fields the app **reads** when a job is created (names inside `customFields`, not the ids above):

| JSON key | Used as |
| --- | --- |
| `areaType` or `area_type` or `jobArea` | garage / patio / pool deck / other |
| `squareFootage` or `square_footage` or `sqft` | number |
| `color` or `flake` | color |
| `salesNotes` or `notes` | sales notes |
| `gateCode` or `gate_code` | gate code |
| `workType` | `repair` or else `install` |

## 3. Webhook workflow

URL: `POST {PUBLIC_API_URL}/webhooks/ghl`  
Header: `X-Webhook-Secret: <GHL_WEBHOOK_SECRET>`  
Optional header: `X-GHL-Delivery` so a retry of the same delivery is ignored.  
Optional query: `?locationId=` when the workflow payload does not already carry a location id.

Standard Workflow Webhook actions send GoHighLevel's native contact payload (`contact_id`, `phone`, `location.id`, `message.body`) and put Custom Data under `customData`. `/webhooks/ghl` reads that shape and the flat JSON examples below.

Trigger the workflow on:

- Opportunity stage change, including the move into Job Scheduled. Only Job Scheduled creates a job. Later stage changes update the existing job. A backward move after completion flags the job and does not reopen it.
- Appointment create, update, or cancel.
- Inbound SMS. A body of STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPT OUT, or a plain-English request such as "stop texting me" opts the customer out. HELP replies with the contractor name, `admin@serviceprolink.io` and `(844) 484-3800`.
- Contact update.

Example body for a job that should be created. Field names can also be snake_case (`pipeline_stage_id`, `first_name`). The app reads both.

```json
{
  "type": "OpportunityStageUpdate",
  "locationId": "ozxZB5ggd8OVEMUDsG5r",
  "pipelineId": "SGVSTRxbNr26MyqYdkg2",
  "pipelineStageId": "b1efe1dd-7b72-441b-9515-1b61a2ab1b6a",
  "opportunity": {
    "id": "OPPORTUNITY_ID",
    "name": "Garage coat",
    "pipelineId": "SGVSTRxbNr26MyqYdkg2",
    "pipelineStageId": "b1efe1dd-7b72-441b-9515-1b61a2ab1b6a",
    "monetaryValue": 4800,
    "contactId": "CONTACT_ID"
  },
  "contact": {
    "id": "CONTACT_ID",
    "firstName": "Sam",
    "lastName": "Rivera",
    "phone": "+18505550144",
    "email": "sam@example.com",
    "address1": "18 Palmetto Drive",
    "city": "Gulf Breeze",
    "state": "FL",
    "postalCode": "32563"
  },
  "customFields": {
    "areaType": "Garage",
    "squareFootage": 500,
    "color": "Domino",
    "gateCode": "4455",
    "salesNotes": "Dog in the backyard."
  },
  "appointment": {
    "id": "APPOINTMENT_ID",
    "startTime": "2026-11-04T14:00:00.000Z",
    "endTime": "2026-11-04T18:00:00.000Z"
  }
}
```

Inbound STOP example:

```json
{
  "type": "InboundMessage",
  "locationId": "ozxZB5ggd8OVEMUDsG5r",
  "contactId": "CONTACT_ID",
  "message": { "body": "STOP", "contactId": "CONTACT_ID" }
}
```

Appointment cancel example. The app flags the open job. It does not delete it.

```json
{
  "type": "AppointmentUpdate",
  "locationId": "ozxZB5ggd8OVEMUDsG5r",
  "appointment": { "id": "APPOINTMENT_ID", "status": "cancelled", "contactId": "CONTACT_ID" }
}
```

Texts the app sends, once live, use the conversations API from `+18508601181`. Automated texts wait until 7:00 AM–8:00 PM America/Chicago. The finished-floor text has no phone number in it:

> Your new floor is finished! You can walk on it in 24 hours and drive on it in 48. Thanks for choosing Fortress Floor Coatings.

Confirm two live API details before the first real text or calendar write: the SMS body field `fromNumber`, and `PUT /calendars/events/appointments/:id` when a job already has an appointment id. Calendar writes are skipped when there is no appointment id.
