# Provider failover sequence (Appendix B)

MSG91 -> Twilio shown; FCM -> APNS follows the same shape with a
per-provider device token. A DND block is the one failure that
never fails over.

```mermaid
sequenceDiagram
    participant E as FailoverEngine
    participant M as MSG91 (priority 1)
    participant T as Twilio (priority 2)
    participant A as AckTracker
    participant P as Provider callback

    E->>M: send(recipient, idempotencyKey=key:sms)
    alt MSG91 transient failure (5xx / 429 / circuit open / quota)
        M-->>E: failed, retryable=true
        E->>A: recordAttempt(msg91, failed)
        E->>T: send(recipient, idempotencyKey=key:sms)
        T-->>E: accepted, providerMessageId
        E->>A: recordAttempt(twilio, accepted)
    else MSG91 DND / consent block
        M-->>E: rejected, errorCode=dnd_blocked
        Note over E,T: No failover. Switching provider<br/>must not bypass TRAI DND.
    else MSG91 permanent failure
        M-->>E: rejected, retryable=false
        Note over E,T: Channel stops; retry/DLQ is Day 9.
    end
    P->>A: applyCallback(providerKey, providerMessageId, delivered)
    A-->>P: matched, applied (monotonic; late sent/failed = conflict)
```
