import type { ChannelMessage, FeatureSummary } from "../../src/core/wire.ts";
import {
  byChannel,
  linesOf,
  ownedFeatures,
  ownedLines,
  readTranscriptView,
  type TranscriptView,
} from "../../ui/src/feed.ts";

export function transcriptOf(
  lines: readonly ChannelMessage[],
  features: readonly FeatureSummary[],
  chat: string,
): TranscriptView {
  const channels = byChannel(lines);
  return readTranscriptView({
    shown: linesOf(channels, chat),
    featureLines: ownedLines(channels, ownedFeatures(features, chat)),
    features,
  });
}
