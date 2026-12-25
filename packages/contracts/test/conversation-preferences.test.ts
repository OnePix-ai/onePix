import { expect, it } from "vitest";
import { conversationPreferences } from "../src/settings.js";

it("enables the three local features and restores safe defaults on invalid input", () => {
 const defaults = conversationPreferences({});
 expect(defaults).toMatchObject({permission:"workspace-write",fontSize:14,autoReview:true,sessionSearch:true,voiceInput:true});
 expect(conversationPreferences({conversation:{permission:"full-access",fontSize:999}})).toEqual(defaults);
 expect(conversationPreferences({conversation:{...defaults,permission:"auto",autoReview:false}}).permission).toBe("workspace-write");
 expect(conversationPreferences({conversation:{...defaults,permission:"read-only",fontSize:18,sessionSearch:false}})).toMatchObject({permission:"read-only",fontSize:18,sessionSearch:false});
});
