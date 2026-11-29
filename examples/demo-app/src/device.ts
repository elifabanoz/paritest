import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

// Primary input of the device: 'fine' for a mouse or trackpad, 'coarse' for touch.
export type PointerKind = 'fine' | 'coarse';

const FINE_POINTER_QUERY = '(pointer: fine)';

function canMatchMedia(): boolean {
  return Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

function readPointerKind(): PointerKind {
  if (!canMatchMedia()) {
    // Native iOS and Android are touch-first.
    return 'coarse';
  }
  return window.matchMedia(FINE_POINTER_QUERY).matches ? 'fine' : 'coarse';
}

// Reports the primary pointer and follows changes (e.g. a tablet docked to a keyboard).
export function usePointerKind(): PointerKind {
  const [pointer, setPointer] = useState<PointerKind>(readPointerKind);

  useEffect(() => {
    if (!canMatchMedia()) {
      return undefined;
    }
    const query = window.matchMedia(FINE_POINTER_QUERY);
    const update = () => setPointer(query.matches ? 'fine' : 'coarse');
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return pointer;
}
