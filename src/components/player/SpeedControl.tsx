'use client';

import { ChevronUpDownIcon, SpeedometerIcon } from '@openreader/ui/icons';
import { useConfig } from '@/contexts/ConfigContext';
import { useCallback, useState } from 'react';
import { PopoverRoot, PopoverSurface, PopoverTrigger, Tooltip } from '@openreader/ui';
import { formatPlaybackSpeed, PlaybackSpeedPanel } from './PlaybackSpeedPanel';

export { MIN_SPEED, MAX_SPEED } from './PlaybackSpeedPanel';

/**
 * Browser playback rate. It changes instantly and never regenerates audio;
 * the model's own speaking speed lives in the voice panel.
 */
export const SpeedControl = ({
  disabled = false,
  setAudioPlayerSpeedAndRestart,
}: {
  disabled?: boolean;
  setAudioPlayerSpeedAndRestart: (speed: number) => void;
}) => {
  const { audioPlayerSpeed } = useConfig();
  const [localAudioSpeed, setLocalAudioSpeed] = useState(audioPlayerSpeed);
  const [savedAudioSpeed, setSavedAudioSpeed] = useState(audioPlayerSpeed);
  if (savedAudioSpeed !== audioPlayerSpeed) {
    setSavedAudioSpeed(audioPlayerSpeed);
    setLocalAudioSpeed(audioPlayerSpeed);
  }

  const handleAudioSpeedChangeComplete = useCallback((speed: number) => {
    if (speed !== audioPlayerSpeed) {
      setAudioPlayerSpeedAndRestart(speed);
    }
  }, [audioPlayerSpeed, setAudioPlayerSpeedAndRestart]);

  return (
    <PopoverRoot>
      <Tooltip label="Playback speed" side="top">
      <PopoverTrigger
        disabled={disabled}
        aria-label={`Playback speed ${formatPlaybackSpeed(localAudioSpeed)}`}
        className="min-h-9 space-x-1 px-2 py-1 text-xs sm:min-h-0 sm:px-2 sm:py-1 sm:text-sm [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:px-2.5 disabled:cursor-wait disabled:opacity-60"
      >
        <SpeedometerIcon className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
        <span>{formatPlaybackSpeed(localAudioSpeed)}</span>
        <ChevronUpDownIcon className="h-2.5 w-2.5 sm:h-3 sm:w-3" />
      </PopoverTrigger>
      </Tooltip>
      <PopoverSurface placement="top">
        <PlaybackSpeedPanel
          speed={localAudioSpeed}
          onChange={setLocalAudioSpeed}
          onCommit={handleAudioSpeedChangeComplete}
        />
      </PopoverSurface>
    </PopoverRoot>
  );
};
