# Tavily provider boundary

- Official API reference: <https://docs.tavily.com/documentation/api-reference/endpoint/search>
- Fixed endpoint: `POST https://api.tavily.com/search`
- The runtime supplies Tavily's documented request authentication internally.
- onePix uses the standard search depth, disables generated answers, raw content, and images, and normalizes only attributable result fields.

This reference describes the reviewed runtime adapter. It does not authorize direct HTTP calls, endpoint overrides, or access to the credential value.
