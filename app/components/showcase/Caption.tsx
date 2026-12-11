import { useState, type ReactNode } from 'react';
import { PersonLink } from './ShowcaseLinks';

const FOLDED_LENGTH = 140;
const HASHTAG_TOKEN = /((?:^|[\s(])#[a-z][a-z0-9_-]{1,29}\b)/gi;

function renderCaptionText(text: string): ReactNode {
  const parts = text.split(HASHTAG_TOKEN);
  return parts.map((part, index) => {
    const match = /^([\s(]?)#([a-z][a-z0-9_-]{1,29})$/i.exec(part);
    if (!match) {
      return part;
    }
    const lead = match[1] ?? '';
    const tag = match[2]!.toLowerCase();
    return (
      <span key={`${index}-${tag}`}>
        {lead}
        <a
          href={`/explore?tag=${encodeURIComponent(tag)}`}
          className="font-medium text-content-link no-underline hover:underline"
        >
          #{match[2]}
        </a>
      </span>
    );
  });
}

/**
 * A post's caption after its author's name, as a picture feed shows it: a long one folds to its first lines with
 * "more". Plain text except clickable `#hashtags` that filter Explore.
 */
export function Caption({ username, text, folded = true }: { username: string; text: string; folded?: boolean }) {
  const [open, setOpen] = useState(!folded || text.length <= FOLDED_LENGTH);
  const shown = open ? text : `${text.slice(0, FOLDED_LENGTH).trimEnd()}… `;
  return (
    <p className="wrap-anywhere whitespace-pre-line text-sm text-content-primary">
      <PersonLink
        username={username}
        className="mr-1.5 font-semibold text-content-primary no-underline hover:underline"
      >
        {username}
      </PersonLink>
      {renderCaptionText(shown)}
      {open ? null : (
        <button type="button" className="text-content-tertiary hover:underline" onClick={() => setOpen(true)}>
          more
        </button>
      )}
    </p>
  );
}
