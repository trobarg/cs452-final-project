import type { ReactNode } from "react";

/** Renders `text` with every occurrence of `query` marked. Case and apostrophe style are ignored. */
export function Highlight(props: { text: string; query: string }) {
  const needle = props.query.trim().replace(/’/g, "'").toLowerCase();
  if (needle.length < 2) return <>{props.text}</>;

  // Same length as the original, so indexes line up.
  const haystack = props.text.replace(/’/g, "'").toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, from)) {
    if (at > from) parts.push(props.text.slice(from, at));
    parts.push(<mark key={at}>{props.text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  parts.push(props.text.slice(from));
  return <>{parts}</>;
}
