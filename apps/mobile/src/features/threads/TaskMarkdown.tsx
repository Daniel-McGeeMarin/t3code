import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseTaskLinkHref } from "@t3tools/shared/taskLinks";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Option from "effect/Option";

import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { appAtomRegistry } from "../../state/atom-registry";
import { resolveThreadLink } from "../../state/entities";
import { defaultGraphEnvironmentAtom } from "../../state/focus";
import { environmentSession } from "../../state/session";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useOpenThreadLink } from "./useOpenThreadLink";

/** Markdown an agent or a person wrote on a task. Its task and chat links open inside the app. */
export function TaskMarkdown({
  text,
  environmentId,
  onOpenTask,
  onOpenThread,
}: {
  text: string;
  /** The server the text came from. Without one its links read from the Factory in use. */
  environmentId?: EnvironmentId | undefined;
  /** Shows a linked task in place, where the screen around the text can. */
  onOpenTask?: ((nodeId: string) => void) | undefined;
  /** Opens a linked chat, where a sheet around the text has to close first. */
  onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
}) {
  const styles = useMarkdownPreviewStyles();
  const navigation = useNavigation();
  const preferred = useAtomValue(defaultGraphEnvironmentAtom);
  const source = environmentId ?? preferred;
  const openThreadLink = useOpenThreadLink(source);
  const openLink = (url: string) => {
    const nodeId = parseTaskLinkHref(url);
    if (nodeId) {
      if (onOpenTask) onOpenTask(nodeId);
      else if (source)
        navigation.navigate("TaskGraph", { environmentId: source, nodeId, explicit: true });
      return;
    }
    // The server that wrote the text serves T3 Code, so its own chat pages open here too.
    const connection = source
      ? appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(source))
      : Option.none();
    const link = parseThreadLinkHref(
      url,
      Option.isSome(connection) ? [connection.value.httpBaseUrl] : [],
    );
    if (!link) return void tryOpenWebLink(url, "markdown-link");
    const ref =
      (source && resolveThreadLink((atom) => appAtomRegistry.get(atom), link, source)) ??
      ((link.environmentId ?? source)
        ? scopeThreadRef((link.environmentId ?? source)!, link.threadId)
        : null);
    if (ref) (onOpenThread ?? openThreadLink)(ref);
  };
  return (
    <SelectableMarkdownText
      markdown={text}
      textStyle={styles.nativeTextStyle}
      onLinkPress={openLink}
    />
  );
}
