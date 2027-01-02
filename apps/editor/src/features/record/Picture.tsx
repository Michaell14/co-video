import { useEffect, useRef } from 'react';

/** The camera as it is being recorded, the way round a mirror shows it: so people know themselves. */
export function Picture({ stream, className }: { stream: MediaStream | null; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!video.current) return;
    video.current.srcObject = stream;
    void video.current.play().catch(() => {});
  }, [stream]);
  if (!stream) return null;
  return <video ref={video} className={className} muted playsInline aria-label="Your camera" />;
}
