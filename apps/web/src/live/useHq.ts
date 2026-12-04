import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { HqLive, type ConnectionState } from './hqLive';
import type { OfficeModel } from './officeModel';

export const HqLiveContext = createContext<HqLive | null>(null);

export function useHqLiveInstance(onSessionEnded: () => void): HqLive {
  const [live] = useState(() => new HqLive({ onSessionEnded }));
  useEffect(() => {
    live.start();
    return () => live.stop();
  }, [live]);
  return live;
}

export function useLive(): HqLive {
  const live = useContext(HqLiveContext);
  if (!live) throw new Error('useLive outside HqLiveContext');
  return live;
}

export function useOfficeModel(): OfficeModel {
  const live = useLive();
  return useSyncExternalStore(live.subscribe, live.getModel);
}

export function useConnection(): ConnectionState {
  const live = useLive();
  return useSyncExternalStore(live.subscribe, live.getConnection);
}
