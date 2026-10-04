// Test-only observation of actual Utility command/response identities. Never synthesizes responses.
exports.create = function create({ write, deadlineMs }) {
  const entries = [];
  let coverageError;
  let drained = false;
  const fail = reason => { coverageError ??= new Error(reason); };
  const record = value => { try { write(value); } catch { fail("response_observer_record_failed"); } };
  const timer = setTimeout(() => {
    for (const entry of entries) if (!entry.settled) entry.fail("response_deadline");
  }, deadlineMs);
  timer.unref();
  return {
    attach(child, role) {
      const requests = new Map();
      child.on("message", message => {
        const entry = requests.get(message?.request_id);
        if (!entry || entry.settled) return;
        if (!message.type?.startsWith("task-session.")) return;
        if (message.type !== entry.expected) {
          entry.fail(message.type === "task-session.failed" ? "actual_failed_response" : "mismatched_response");
          return;
        }
        entry.settled = true;
        record({ event: "utility_response_observed", role, request_id: entry.id, type: message.type });
        entry.resolve();
      });
      child.once("exit", () => {
        for (const entry of requests.values()) if (!entry.settled) entry.fail("child_exit_before_response");
      });
      const original = child.postMessage;
      child.postMessage = function observedPost(...args) {
        const command = args[0];
        let entry;
        if (typeof command?.type === "string" && command.type.startsWith("task-session.")) {
          const id = command.request_id;
          if (typeof id !== "string" || id.length > 256 || command.type.length > 80 || entries.length >= 4096 || requests.has(id)) {
            fail("response_observer_identity_or_capacity");
          } else {
            let resolve, reject;
            const promise = new Promise((done, failed) => { resolve = done; reject = failed; });
            // Retain rejection for drain, while avoiding an unhandled rejection before that join.
            void promise.catch(() => undefined);
            entry = { id, promise, resolve, settled: false,
              expected: command.type === "task-session.list" ? "task-session.listed" : command.type === "task-session.delete" ? "task-session.deleted" : "task-session.detail",
              fail(reason) {
                if (this.settled) return;
                this.settled = true;
                record({ event: "utility_response_failed", role, request_id: id, reason });
                reject(new Error(reason));
              },
            };
            requests.set(id, entry);
            entries.push(entry);
            record({ event: "utility_command_observed", role, request_id: id, type: command.type });
            if (drained) entry.fail("command_after_drain");
          }
        }
        try { return Reflect.apply(original, this, args); }
        catch (error) { entry?.fail("original_post_throw"); throw error; }
      };
    },
    async drain() {
      let consumed = 0;
      const failures = [];
      while (consumed < entries.length) {
        const originals = entries.slice(consumed);
        consumed += originals.length;
        const results = await Promise.allSettled(originals.map(entry => entry.promise));
        failures.push(...results.filter(result => result.status === "rejected"));
      }
      if (coverageError || failures.length) throw coverageError ?? new Error("Original Utility response observation failed");
      drained = true;
      clearTimeout(timer);
      record({ event: "utility_responses_consumed", count: consumed });
    },
  };
};
