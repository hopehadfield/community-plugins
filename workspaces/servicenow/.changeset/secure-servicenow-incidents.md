---
'@backstage-community/plugin-servicenow-backend': patch
'@backstage-community/plugin-servicenow': patch
---

Restrict entity incidents to catalog entities owned by the signed-in user, resolving ServiceNow annotations on the backend. Show the signed-in user's own incidents without accepting a requested email. Incident queries now reject caller-supplied ServiceNow scopes and filters that bypass the authorized scope.
