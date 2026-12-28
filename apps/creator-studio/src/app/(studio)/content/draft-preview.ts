import { finalizedPoll, type PollDraft } from './poll-draft';
import { finalizedPlaceName } from './place-draft';
import { pageReplyScopeAllowed, REPLY_OPTIONS, type PostPrivacy } from './post-privacy';
import type { OwnedMediaChoice } from './owned-media';

type PreviewInput = {
  body: string;
  identity: string;
  audience: string;
  asPage: boolean;
  scheduling: boolean;
  scheduleInstant: string;
  selected: readonly OwnedMediaChoice[];
  poll: PollDraft | null;
  pollLimit: number;
  privacy: PostPrivacy;
  placeName: string;
  blocked: boolean;
};
export function draftPreview(input: PreviewInput) {
  const poll = input.poll && finalizedPoll(input.poll, input.pollLimit);
  const place = finalizedPlaceName(input.placeName);
  const reply = REPLY_OPTIONS.find((option) => option.value === input.privacy.replySettings);
  return {
    body: input.body,
    identity: input.identity,
    audience: input.audience,
    timing: input.scheduling
      ? input.scheduleInstant
        ? 'Scheduled for ' + input.scheduleInstant
        : 'Scheduled time needs review'
      : 'Publish now',
    attachments: input.selected.map((choice) => ({
      label: choice.kind === 'IMAGE' ? 'Image' : choice.kind === 'VIDEO' ? 'Video' : 'GIF',
      ...(choice.altText ? { altText: choice.altText } : {}),
    })),
    poll: poll ? { ...poll } : null,
    pollIncomplete: Boolean(input.poll && !poll),
    reply:
      reply && (!input.asPage || pageReplyScopeAllowed(reply.value))
        ? reply.label
        : 'Reply setting needs review',
    sharing: input.privacy.allowReshare ? 'Allowed when otherwise permitted' : 'Not allowed',
    place: place ?? 'Place name needs review',
    blocked: input.blocked,
  };
}
