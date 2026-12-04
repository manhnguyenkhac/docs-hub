---
paths:
  - "docs/**"
  - "README.md"
---

# Project docs (Vietnamese, public)

- Write in Vietnamese with full diacritics; keep technical names (APIs, commands, file paths) as they are.
- Public repository: no customer names, old page URLs, IP addresses, personal data or secrets. Refer to existing pages as P1–P8.
- `DECISIONS.md` is append-only: add `D-xx` entries with Bối cảnh / Lựa chọn / Lý do / Đã loại; supersede old entries with "Thay thế bởi D-xx" instead of deleting them.
- `PLAN.md`: `- [ ]` todo, `- [~]` in progress with `#issue`, `- [x]` only after the "Xong khi" check was actually run.
- Keep `ARCHITECTURE.md` in sync with the code in the same PR that changes behaviour.
