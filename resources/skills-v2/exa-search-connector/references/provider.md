# Exa provider boundary

- Official API reference: <https://exa.ai/docs/reference/search>
- Fixed endpoint: `POST https://api.exa.ai/search`
- The runtime supplies Exa's documented authentication header internally.
- onePix requests bounded text content and normalizes only title, canonical HTTPS URL, snippet, and publication date.

This reference describes the reviewed runtime adapter. It does not authorize direct HTTP calls, endpoint overrides, or access to the credential value.
