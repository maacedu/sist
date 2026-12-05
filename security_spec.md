# Security Specification — El Nathan Inteligente

## 1. Data Invariants
1. **Identity & Verification**: Every read/write requires an authenticated user with `request.auth.token.email_verified == true`.
2. **PII Isolation (CPF & Private Driver Info)**: Sensitive driver fields (`cpf`, full `phone`, `pixKey`) live exclusively in `/drivers/{driverId}/private/{docId}` and are readable/writable only by verified Admins or the record owner, never exposed to general list queries.
3. **Immutable Audit Trail**: `/auditLogs/{logId}` supports `create` and `get`/`list` for authorized users, and strictly denies `update` and `delete` to preserve tamper-evident history.
4. **No Duplicate or Tampered Settlements or Invoices**: Once a `Trip` is marked `paymentStatus: 'pago'` with a `paymentId`, only an Admin can reopen or modify financial settlement fields. Client invoices (`ClientInvoice`) follow strict `aberta -> recebida` or Admin-only reversal (`cancelada`) with synchronized `Trip.clientBillingStatus`.
5. **Least-Privilege Default Onboarding**: New non-root accounts default strictly to `role: 'visualizador'` (`status: 'ativo'`) until explicitly promoted by an Admin; `visualizador` accounts cannot write to operational collections in Firestore Rules (`isEditor()`).
6. **Strict Key & Size Enforcement**: Every entity uses strict `hasAll` + `hasOnly` key checks, string `.size()` limits, `isValidId()` regex validation on document IDs, and `request.time` server timestamp enforcement for `createdAt`/`updatedAt`.
7. **No Client Query Delegation**: Every `allow list` checks `isRootAdmin()` or `resource.data.ownerId == request.auth.uid || request.auth.uid in resource.data.authorizedUids` without calling `get()` or `exists()`.

## 2. "Dirty Dozen" Adversarial Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated read/write**: `auth = null` attempting `get /trips/t1` -> DENIED.
2. **Unverified email spoofing**: `auth = { uid: 'u2', token: { email: 'elnathan.transportes@gmail.com', email_verified: false } }` attempting `list /drivers` -> DENIED.
3. **Privilege escalation on user signup**: Non-admin user creating `/users/u2` with `{ role: 'admin' }` -> DENIED.
4. **Role escalation on user update**: Operator updating `/users/u2` changing `role` from `'operador'` to `'admin'` -> DENIED.
5. **Shadow / Ghost field injection**: Creating a `/trips/t1` payload with extra `{ isApprovedByAdmin: true }` -> DENIED (`hasOnly` rejects).
6. **ID Poisoning**: Creating `/drivers/<2000-char-junk-id>` -> DENIED (`isValidId` rejects `>128` chars or invalid characters).
7. **PII Leak (Non-owner / Non-admin reading driver CPF)**: Non-admin operator reading `/drivers/d1/private/pii` -> DENIED.
8. **Audit Log Tampering**: Any user attempting `update` or `delete` on `/auditLogs/log1` -> DENIED.
9. **Timestamp Forgery**: Creating `/trips/t1` with backdated `createdAt` not equal to `request.time` -> DENIED.
10. **OwnerId Hijacking**: Updating `/trips/t1` changing `ownerId` to another UID -> DENIED.
11. **Negative KM / Invalid Financial Type**: Creating `/trips/t1` with `km: -50` or `clientBilling: "500"` -> DENIED.
12. **Blanket List Scraping**: Unrelated user with `uid: 'attacker'` not in `authorizedUids` calling `list /trips` -> DENIED.
