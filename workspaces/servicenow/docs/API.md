# REST API

The ServiceNow backend plugin provides a REST API to interact with ServiceNow.

## Endpoints

### GET /health

Returns the health status of the plugin.

- **Request:** `GET /health`
- **Response:**
  - `200 OK` with a JSON body: `{"status": "ok"}`

### GET /incidents

Fetches incidents for the authenticated user's catalog email, or for an authorized catalog entity. The backend reads ServiceNow annotation values from the catalog; callers cannot supply an email, ServiceNow entity ID, or incident annotation filters.

- **Request:** `GET /incidents`
- **Query Parameters:**
  - `entityRef` (string, optional): A Backstage catalog entity reference (for example, `component:default/my-service`). The authenticated user must own the entity (directly or through an ownership group), or be that user entity. The entity must have a `servicenow.com/entity-id` annotation. When omitted, incidents are scoped to the authenticated user's catalog email.
  - `limit` (number, optional): The maximum number of incidents to return.
  - `offset` (number, optional): The number of incidents to skip.
  - `order` (`asc` | `desc`, optional): The order to sort the incidents.
  - `orderBy` (string, optional): The field to order the incidents by. Allowed values are: `number`, `state`, `short_description`, `assignment_group`, `sys_updated_on`, `sys_created_on`, `priority`, `caller_id`.
  - `priority` (string, optional): A comma-separated list of priority values to filter by, prefixed with `IN`. Example: `IN1,2,3`. Allowed values are `1`, `2`, `3`, `4`, `5`.
  - `state` (string, optional): A comma-separated list of state values to filter by, prefixed with `IN`. Example: `IN1,2`. Allowed values are `1`, `2`, `3`, `6`, `7`, `8`.
  - `search` (string, optional): A search term to filter incidents by.
- **Response:**
  - `200 OK`: A JSON array of incidents.
  - `400 Bad Request`: If there's an issue with the query parameters.
  - `401 Unauthorized`: If the request is not authenticated.
  - `403 Forbidden`: If the caller does not own the requested entity or has no catalog email for a personal incident query.
  - `500 Internal Server Error`: For any other failures during the process.
