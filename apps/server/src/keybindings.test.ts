import {
  KeybindingRule,
  KeybindingsConfig,
  KeybindingsConfigError,
} from "@t3tools/contracts/keybindings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { assertFailure } from "@effect/vitest/utils";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";
import * as SharedKeybindings from "@t3tools/shared/keybindings";

const KeybindingsConfigJson = Schema.fromJsonString(KeybindingsConfig);
const encodeKeybindingsConfigJson = Schema.encodeEffect(KeybindingsConfigJson);
const decodeKeybindingsConfigJson = Schema.decodeUnknownEffect(KeybindingsConfigJson);
const layerKeybindings = () => {
  return Keybindings.layer.pipe(
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-keybindings-test-",
        }),
      ),
    ),
  );
};

const toDetailResult = <A, R>(effect: Effect.Effect<A, KeybindingsConfigError, R>) =>
  effect.pipe(
    Effect.mapError((error) => error.detail),
    Effect.result,
  );

const writeKeybindingsConfig = (configPath: string, rules: readonly KeybindingRule[]) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const encoded = yield* encodeKeybindingsConfigJson(rules);
    yield* fileSystem.makeDirectory(path.dirname(configPath), { recursive: true });
    yield* fileSystem.writeFileString(configPath, encoded);
  });

const readKeybindingsConfig = (configPath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const rawConfig = yield* fileSystem.readFileString(configPath);
    return yield* decodeKeybindingsConfigJson(rawConfig);
  });

it.layer(NodeServices.layer)("keybindings", (it) => {
  it.effect("parses shortcuts including plus key", () =>
    Effect.sync(() => {
      assert.deepEqual(SharedKeybindings.parseKeybindingShortcut("mod+j"), {
        key: "j",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        modKey: true,
      });
      assert.deepEqual(SharedKeybindings.parseKeybindingShortcut("mod++"), {
        key: "+",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        modKey: true,
      });
      assert.deepEqual(SharedKeybindings.parseKeybindingShortcut(" mod + shift + k "), {
        key: "k",
        metaKey: false,
        ctrlKey: false,
        shiftKey: true,
        altKey: false,
        modKey: true,
      });
      assert.strictEqual(SharedKeybindings.parseKeybindingShortcut("mod+space")?.key, " ");
    }),
  );

  it.effect("compiles valid rule with parsed when AST", () =>
    Effect.sync(() => {
      const compiled = SharedKeybindings.compileResolvedKeybindingRule({
        key: "mod+d",
        command: "terminal.split",
        when: "terminalOpen && !terminalFocus",
      });

      assert.deepEqual(compiled, {
        command: "terminal.split",
        shortcut: {
          key: "d",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          modKey: true,
        },
        whenAst: {
          type: "and",
          left: { type: "identifier", name: "terminalOpen" },
          right: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
        },
      });
    }),
  );

  it.effect("bootstraps default keybindings when config file is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      assert.isFalse(yield* fs.exists(keybindingsConfigPath));

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(persisted, SharedKeybindings.DEFAULT_KEYBINDINGS);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  const oldGraph = { key: "alt+g", command: "graph.toggle", when: "!terminalFocus" } as const;
  it.effect("moves the legacy graph shortcut in place once and respects a later rebind", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath: path } = yield* ServerConfig.ServerConfig;
      const { syncDefaultKeybindingsOnStartup: sync } = yield* Keybindings.Keybindings;
      const original = SharedKeybindings.DEFAULT_KEYBINDINGS.map((rule) =>
        rule.command === "graph.toggle" ? oldGraph : rule,
      );
      yield* writeKeybindingsConfig(path, original);
      yield* sync;
      assert.deepEqual(yield* readKeybindingsConfig(path), SharedKeybindings.DEFAULT_KEYBINDINGS);
      yield* writeKeybindingsConfig(path, original);
      yield* sync;
      assert.deepEqual(yield* readKeybindingsConfig(path), original);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("retires Alt+G without duplicating an existing graph default", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath: path } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(path, [oldGraph, ...SharedKeybindings.DEFAULT_KEYBINDINGS]);
      yield* (yield* Keybindings.Keybindings).syncDefaultKeybindingsOnStartup;
      assert.deepEqual(yield* readKeybindingsConfig(path), SharedKeybindings.DEFAULT_KEYBINDINGS);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("leaves a conflicting shortcut and customized graph bindings intact", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath: path } = yield* ServerConfig.ServerConfig;
      const { syncDefaultKeybindingsOnStartup: sync } = yield* Keybindings.Keybindings;
      const original = [oldGraph, { key: "Alt+E", command: "terminal.split" }] as const;
      yield* writeKeybindingsConfig(path, original);
      yield* sync;
      assert.deepEqual((yield* readKeybindingsConfig(path)).slice(-2), [...original]);
      yield* writeKeybindingsConfig(path, [oldGraph]);
      yield* sync;
      assert.deepEqual((yield* readKeybindingsConfig(path)).at(-1), oldGraph);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves a customized graph condition even when Alt+E is free", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath: path } = yield* ServerConfig.ServerConfig;
      const custom = { ...oldGraph, when: "terminalOpen" };
      yield* writeKeybindingsConfig(path, [custom]);
      yield* (yield* Keybindings.Keybindings).syncDefaultKeybindingsOnStartup;
      assert.deepEqual((yield* readKeybindingsConfig(path)).at(-1), custom);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("uses defaults in runtime when config is malformed without overriding file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(keybindingsConfigPath, "{ not-json");

      const keybindings = yield* Keybindings.Keybindings;
      const configState = yield* keybindings.loadConfigState;

      assert.deepEqual(
        configState.keybindings,
        SharedKeybindings.compileResolvedKeybindingsConfig(SharedKeybindings.DEFAULT_KEYBINDINGS),
      );
      assert.deepEqual(configState.issues, [
        {
          kind: "keybindings.malformed-config",
          message: configState.issues[0]?.message ?? "",
        },
      ]);
      assert.equal(yield* fs.readFileString(keybindingsConfigPath), "{ not-json");
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("loads valid shortcuts around retired and newer commands without config issues", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const custom = [
        { key: "alt+l", command: "sidebar.focus" },
        { key: "alt+c", command: "thread.critical" },
        { key: "alt+b", command: "thread.background" },
        { key: "alt+d", command: "sidebar.backgroundAgents" },
        { key: "alt+p", command: "future.command" },
        { key: "alt+r", command: "script.run-tests.run" },
      ];
      yield* fs.writeFileString(keybindingsConfigPath, JSON.stringify(custom));
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const state = yield* keybindings.getSnapshot;
      assert.deepEqual(state.issues, []);
      assert.deepEqual(
        state.keybindings
          .filter(
            (rule) => rule.command === "sidebar.focus" || rule.command === "script.run-tests.run",
          )
          .map(({ command, shortcut }) => [command, shortcut.key]),
        [
          ["sidebar.focus", "l"],
          ["script.run-tests.run", "r"],
        ],
      );
      assert.deepEqual(
        JSON.parse(yield* fs.readFileString(keybindingsConfigPath)).slice(-custom.length),
        custom,
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("ignores invalid entries in runtime and reports them as issues", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        keybindingsConfigPath,
        JSON.stringify([
          { key: "mod+j", command: "terminal.toggle" },
          { key: "mod+shift+d+o", command: "terminal.new" },
          { key: "mod+x", command: 45 },
          { key: "mod+", command: "sidebar.toggle" },
          { key: "mod+a+++", command: "sidebar.toggle" },
          { key: "mod+shift k", command: "commandPalette.toggle" },
        ]),
      );

      const keybindings = yield* Keybindings.Keybindings;
      const configState = yield* keybindings.loadConfigState;

      assert.isTrue(configState.keybindings.some((entry) => entry.command === "terminal.toggle"));
      assert.isFalse(
        configState.keybindings.some((entry) => String(entry.command) === "invalid.command"),
      );
      assert.deepEqual(configState.issues, [
        {
          kind: "keybindings.invalid-entry",
          index: 1,
          message: configState.issues[0]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 2,
          message: configState.issues[1]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 3,
          message: configState.issues[2]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 4,
          message: configState.issues[3]?.message ?? "",
        },
        {
          kind: "keybindings.invalid-entry",
          index: 5,
          message: configState.issues[4]?.message ?? "",
        },
      ]);
      assert.deepEqual(
        configState.keybindings
          .filter((entry) => entry.command === "commandPalette.toggle")
          .map((entry) => entry.shortcut.key),
        ["k"],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect(
    "upserts missing default keybindings on startup without overriding existing command rules",
    () =>
      Effect.gen(function* () {
        const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
        yield* writeKeybindingsConfig(keybindingsConfigPath, [
          { key: "mod+shift+y", command: "terminal.toggle" },
          { key: "mod+shift+r", command: "script.run-tests.run" },
          { key: "mod+shift+b", command: "script.custom-panel.run" },
          {
            key: "mod+shift+b",
            command: "script.custom-composer.run",
            when: "composerFocus",
          },
        ]);

        const keybindings = yield* Keybindings.Keybindings;
        yield* keybindings.syncDefaultKeybindingsOnStartup;

        const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
        const byCommand = new Map(persisted.map((entry) => [entry.command, entry]));

        const persistedToggle = byCommand.get("terminal.toggle");
        assert.isNotNull(persistedToggle);
        assert.equal(persistedToggle?.key, "mod+shift+y");
        assert.isFalse(
          persisted.some((entry) => entry.command === "terminal.toggle" && entry.key === "mod+j"),
        );

        for (const defaultRule of SharedKeybindings.DEFAULT_KEYBINDINGS) {
          assert.isTrue(byCommand.has(defaultRule.command), `expected ${defaultRule.command}`);
        }
        assert.isTrue(byCommand.has("script.run-tests.run"));

        const configState = yield* keybindings.loadConfigState;
        assert.deepEqual(
          configState.keybindings
            .filter((entry) => entry.shortcut.key === "b" && entry.shortcut.shiftKey)
            .map((entry) => entry.command),
          ["threadPanel.toggle", "script.custom-panel.run", "script.custom-composer.run"],
        );
      }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("moves the saved Ctrl+Tab defaults to sidebar order only once", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const recent = { key: "ctrl+tab", command: "thread.recent.next", when: "isDesktop" } as const;
      const custom = { key: "ctrl+j", command: "thread.recent.next" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+]", command: "thread.next" },
        { key: "mod+shift+[", command: "thread.previous" },
        recent,
        { key: "ctrl+shift+tab", command: "thread.recent.previous", when: "isDesktop" },
        custom,
      ]);

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(
        persisted.filter((rule) => rule.key.endsWith("+tab")),
        [
          { key: "ctrl+tab", command: "thread.next", when: "isDesktop" },
          { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop" },
        ],
      );
      assert.deepEqual(
        persisted.filter((rule) => rule.command === "thread.recent.next"),
        [custom],
      );

      // A user can opt back into recent threads after upgrading.
      yield* keybindings.upsertKeybindingRule({
        ...recent,
        replace: { ...recent, command: "thread.next" },
      });
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      assert.deepEqual((yield* readKeybindingsConfig(keybindingsConfigPath)).at(-1), recent);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("adds Ctrl+Tab to stable configs that already recorded the first migrations", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const saved: readonly KeybindingRule[] = [
        { key: "mod+shift+[", command: "thread.previous" },
        { key: "mod+shift+]", command: "thread.next" },
      ];
      const keybindings = yield* Keybindings.Keybindings;
      const tabRulesAfterSync = Effect.gen(function* () {
        yield* keybindings.syncDefaultKeybindingsOnStartup;
        const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
        return persisted.filter((rule) => rule.key.endsWith("+tab"));
      });
      const tabRulesAfterUpgrade = Effect.fnUntraced(function* (rules: readonly KeybindingRule[]) {
        yield* writeKeybindingsConfig(keybindingsConfigPath, rules);
        yield* fileSystem.writeFileString(
          path.join(path.dirname(keybindingsConfigPath), "keybindings-migrations"),
          "thread.next:ctrl+tab\nthread.previous:ctrl+shift+tab\n",
        );
        return yield* tabRulesAfterSync;
      });
      assert.deepEqual(yield* tabRulesAfterUpgrade(saved), [
        { key: "ctrl+tab", command: "thread.next", when: "isDesktop" },
        { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop" },
      ]);

      // Deleting them afterwards sticks.
      yield* writeKeybindingsConfig(keybindingsConfigPath, saved);
      assert.deepEqual(yield* tabRulesAfterSync, []);

      // A condition the user narrowed is not widened by a second rule.
      const narrowed: readonly KeybindingRule[] = [
        { key: "ctrl+tab", command: "thread.next", when: "isDesktop && !terminalFocus" },
        { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop && !terminalFocus" },
      ];
      assert.deepEqual(yield* tabRulesAfterUpgrade([...saved, ...narrowed]), narrowed);

      // A direction the user moved to another key keeps only that key.
      const remapped: KeybindingRule = { key: "ctrl+alt+y", command: "thread.next" };
      assert.deepEqual(yield* tabRulesAfterUpgrade([...saved, remapped]), [
        { key: "ctrl+shift+tab", command: "thread.previous", when: "isDesktop" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("moves configs saved with Cmd+Shift+3/4 usage shortcuts to the macOS ones", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+3", command: "usage.period.month", when: "usagePageOpen" },
        { key: "mod+shift+4", command: "usage.period.quarter", when: "usagePageOpen" },
      ]);

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const usageRules = persisted.filter(
        (entry) =>
          entry.command === "usage.period.month" || entry.command === "usage.period.quarter",
      );
      assert.deepEqual(usageRules, [
        { key: "mod+alt+3", command: "usage.period.month", when: "usagePageOpen && isMac" },
        { key: "mod+alt+4", command: "usage.period.quarter", when: "usagePageOpen && isMac" },
        { key: "mod+shift+3", command: "usage.period.month", when: "usagePageOpen && !isMac" },
        { key: "mod+shift+4", command: "usage.period.quarter", when: "usagePageOpen && !isMac" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("skips conflicting default keybindings on startup and logs a detailed warning", () => {
    const messages: string[] = [];
    const logger = Logger.make(({ message }) => {
      messages.push(String(message));
    });

    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const custom = { key: "mod+j", command: "script.custom-action.run", note: "mine" };
      yield* fs.writeFileString(keybindingsConfigPath, JSON.stringify([custom]));

      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.isFalse(persisted.some((entry) => entry.command === "terminal.toggle"));
      assert.isTrue(persisted.some((entry) => entry.command === "script.custom-action.run"));
      assert.deepEqual(JSON.parse(yield* fs.readFileString(keybindingsConfigPath)).at(-1), custom);

      assert.isTrue(
        messages.some((message) =>
          message.includes("skipping default keybinding due to shortcut conflict"),
        ),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layerKeybindings(), Logger.layer([logger], { mergeWithExisting: false })),
      ),
    );
  });

  it.effect("appends additional custom keybindings for the same command", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.upsertKeybindingRule({
        key: "mod+shift+r",
        command: "script.run-tests.run",
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [
        { key: "mod+r", command: "script.run-tests.run" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("replaces only the targeted custom keybinding", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.upsertKeybindingRule({
        key: "mod+alt+r",
        command: "script.run-tests.run",
        replace: { key: "mod+r", command: "script.run-tests.run" },
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [
        { key: "mod+shift+r", command: "script.run-tests.run" },
        { key: "mod+alt+r", command: "script.run-tests.run" },
      ]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("removes only the targeted custom keybinding", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+r", command: "script.run-tests.run" },
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.removeKeybindingRule({
        key: "mod+r",
        command: "script.run-tests.run",
      });

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      const persistedView = persisted.map(({ key, command }) => ({ key, command }));
      assert.deepEqual(persistedView, [{ key: "mod+shift+r", command: "script.run-tests.run" }]);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves sibling shortcuts when editing an inherited shortcut", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const target = { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" } as const;
      const sibling = { ...target, key: "mod+n" };
      const unrelated = { ...sibling, command: "threadPanel.toggle" } as const;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [unrelated]);

      const replacement = { ...target, key: "f8" };
      const saved = yield* keybindings.upsertKeybindingRule({
        ...replacement,
        replace: { ...target, key: "Shift+Mod+O", when: "!(terminalFocus)" },
      });
      const relevant = (rule: (typeof saved.keybindings)[number]) =>
        rule.command === target.command || rule.command === unrelated.command;
      const expected = SharedKeybindings.compileResolvedKeybindingsConfig([
        sibling,
        unrelated,
        replacement,
      ]);
      assert.deepEqual(saved.keybindings.filter(relevant), expected);

      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const snapshot = yield* keybindings.getSnapshot;
      assert.deepEqual(snapshot.keybindings.filter(relevant), expected);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves sibling shortcuts when replacing a shortcut this config lacks", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      const reset = { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" } as const;
      const sibling = { ...reset, key: "mod+n" };
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);

      const saved = yield* keybindings.upsertKeybindingRule({
        ...reset,
        replace: { ...reset, key: "f8" },
      });
      assert.deepEqual(
        saved.keybindings.filter((rule) => rule.command === reset.command),
        SharedKeybindings.compileResolvedKeybindingsConfig([sibling, reset]),
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("preserves sibling shortcuts when adding to an inherited command", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const keybindings = yield* Keybindings.Keybindings;
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);

      const added = { key: "f9", command: "chat.new" } as const;
      const saved = yield* keybindings.upsertKeybindingRule(added);
      assert.deepEqual(
        saved.keybindings.filter((rule) => rule.command === added.command),
        SharedKeybindings.compileResolvedKeybindingsConfig([
          { key: "mod+n", command: added.command, when: "!terminalFocus" },
          { key: "mod+shift+o", command: added.command, when: "!terminalFocus" },
          added,
        ]),
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("unassigns a shortcut without restoring it on startup and can reassign it", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, []);
      const keybindings = yield* Keybindings.Keybindings;
      const target = SharedKeybindings.DEFAULT_KEYBINDINGS.find(
        (rule) => rule.command === "composer.sendBackground",
      )!;
      const siblings = SharedKeybindings.DEFAULT_KEYBINDINGS.filter(
        (rule) => rule.command === target.command && rule !== target,
      );
      const removed = yield* keybindings.upsertKeybindingRule({
        ...target,
        when: "false",
        replace: target,
      });
      const expected = SharedKeybindings.compileResolvedKeybindingsConfig([
        ...siblings,
        { ...target, when: "false" },
      ]);
      assert.deepEqual(
        removed.keybindings.filter((rule) => rule.command === target.command),
        expected,
      );
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const snapshot = yield* keybindings.getSnapshot;
      assert.deepEqual(
        snapshot.keybindings.filter((rule) => rule.command === target.command),
        expected,
      );
      const restored = yield* keybindings.upsertKeybindingRule({
        ...target,
        replace: { ...target, when: "false" },
      });
      assert.deepEqual(
        restored.keybindings.filter((rule) => rule.command === target.command),
        SharedKeybindings.compileResolvedKeybindingsConfig([...siblings, target]),
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("keeps entries it cannot decode when editing other keybindings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const futureCommand = { key: "mod+shift+k", command: "command.from-a-newer-build" };
      const badShortcut = { key: "mod+shift+d+o", command: "terminal.new" };
      yield* fs.writeFileString(
        keybindingsConfigPath,
        JSON.stringify([
          { key: "mod+r", command: "script.run-tests.run", note: "mine" },
          futureCommand,
          badShortcut,
        ]),
      );
      const keybindings = yield* Keybindings.Keybindings;
      const persisted = Effect.map(fs.readFileString(keybindingsConfigPath), JSON.parse);

      const saved = yield* keybindings.upsertKeybindingRule({
        key: "mod+shift+r",
        command: "script.run-tests.run",
      });
      assert.equal(saved.issues.length, 1);
      assert.deepEqual(yield* persisted, [
        { key: "mod+r", command: "script.run-tests.run", note: "mine" },
        futureCommand,
        badShortcut,
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);

      const removed = yield* keybindings.removeKeybindingRule({
        key: "mod+r",
        command: "script.run-tests.run",
      });
      assert.deepEqual(yield* persisted, [
        futureCommand,
        badShortcut,
        { key: "mod+shift+r", command: "script.run-tests.run" },
      ]);
      const { issues } = yield* keybindings.loadConfigState;
      assert.deepEqual(removed.issues, issues);
      assert.deepEqual(
        issues.map((issue) => issue.kind === "keybindings.invalid-entry" && issue.index),
        [1],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("refuses to overwrite malformed keybindings config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(keybindingsConfigPath, "{ not-json");

      const result = yield* Effect.gen(function* () {
        const keybindings = yield* Keybindings.Keybindings;
        return yield* keybindings.upsertKeybindingRule({
          key: "mod+shift+r",
          command: "script.run-tests.run",
        });
      }).pipe(toDetailResult);
      assertFailure(result, "expected JSON array");

      const persistedRaw = yield* fs.readFileString(keybindingsConfigPath);
      assert.equal(persistedRaw, "{ not-json");
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("migrates untouched composer.dictation mod+shift+d to alt+x once", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      yield* writeKeybindingsConfig(keybindingsConfigPath, [
        { key: "mod+shift+d", command: "composer.dictation", when: "!terminalFocus" },
      ]);
      const keybindings = yield* Keybindings.Keybindings;
      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const persisted = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(
        persisted.filter((entry) => entry.command === "composer.dictation"),
        [{ key: "alt+x", command: "composer.dictation", when: "!terminalFocus" }],
      );

      // Re-customizing back to mod+shift+d stays respected on subsequent startups.
      yield* keybindings.upsertKeybindingRule({
        key: "mod+shift+d",
        command: "composer.dictation",
        when: "!terminalFocus",
        replace: { key: "alt+x", command: "composer.dictation", when: "!terminalFocus" },
      });
      yield* keybindings.syncDefaultKeybindingsOnStartup;
      const afterCustom = yield* readKeybindingsConfig(keybindingsConfigPath);
      assert.deepEqual(
        afterCustom.filter((entry) => entry.command === "composer.dictation"),
        [{ key: "mod+shift+d", command: "composer.dictation", when: "!terminalFocus" }],
      );
    }).pipe(Effect.provide(layerKeybindings())),
  );
});
