# Repair generated series screenplay evidence

The first script response completed with `stop` and used 3,854 of 8,192 output tokens. The model supplied an invalid screenplay source map, an incorrect range for one literal quote, and a second quote absent from the screenplay. The screenplay also left the corresponding garden entry unstated. The completed provider receipt remains the record of that response.

The generated proposal uses the screenplay fields without `source_map`, the existing requirements and changes, and scene or utterance IDs with literal evidence quotes. The context compiler advertises this strict schema and asks the model to write the screenplay and show expected state changes before citing evidence. The adapter locates each quote exactly once in its declared field and derives the canonical UTF-16 range. The canonical proposal, script owner, story state checks, original provider receipt, and task budget remain authoritative.

1. Add failing context and adapter regressions for the advertised schema, valid Chinese text and supplementary characters, invalid locators, overlapping matches, unexpected fields, and canonical story state validation.
2. Derive one generated proposal schema in `@onepix/domain` from the canonical field schemas. Use it in the compiler and adapter. Bind literal quotes in the adapter and parse the canonical proposal before returning it.
3. Exercise the native host with dispatched, unknown, failed and retained successful original text calls, plus a delegated child call. Check the authenticated original operation before new script dispatch. The existing provider accounting verifies and charges the current call.
4. Run the affected compiler, adapter, story state, and native script owner tests. The parent verifies types and builds the desktop app.
5. Resume the original failed checkpoint in onePix. Its revised script body changes the request digest while using the original authorization and budget. Verify the existing receipt and each resulting episode.
