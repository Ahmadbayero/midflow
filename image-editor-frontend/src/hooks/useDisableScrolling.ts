import { useCallback } from 'react';

export default function useDisableScrolling() {
  const disable = useCallback(() => {
    document.body.style.overflow = 'hidden';
  }, []);

  const enable = useCallback(() => {
    document.body.style.overflow = 'auto';
  }, []);

  return { enable, disable };
}
