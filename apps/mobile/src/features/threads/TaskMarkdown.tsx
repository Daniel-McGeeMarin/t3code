import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";

export function TaskMarkdown({ text }: { text: string }) {
  const styles = useMarkdownPreviewStyles();
  return (
    <SelectableMarkdownText
      markdown={text}
      textStyle={styles.nativeTextStyle}
      onLinkPress={(url) => void tryOpenWebLink(url, "markdown-link")}
    />
  );
}
