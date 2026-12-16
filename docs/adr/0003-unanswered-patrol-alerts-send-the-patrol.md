# Unanswered Patrol Alerts send the Patrol

The first brief said "Yövahti never auto-dials 112": the Operator confirmed every Patrol Alert, and only the Operator could escalate. We changed this on 16 Dec 2026. A person lying still in the cold must not wait on someone who stepped away from the dashboard. Now a Patrol Alert the Operator has not confirmed or dismissed within 22 s sends the Patrol by itself. Emergency services (112) can be called by the Operator at any time, by the Patrol from the spot, or at once on every Patrol Alert if the Operator has switched that on. We accept more Patrols sent for nothing in return for never leaving an alert unanswered.

## Consequences

- An Operator Action of `confirm` can come from the dashboard's timer, not from the Operator. The backend cannot tell the two apart.
- The 22 s timer runs in each open dashboard, not in the backend. With several dashboards open, the first one to time out sends the Patrol.
- The pitch can no longer say "a human always confirms before 112". It can say that the Operator can stop any alert within 22 s, and that a Patrol sees the person before any ambulance is called, unless the Operator chose otherwise.
