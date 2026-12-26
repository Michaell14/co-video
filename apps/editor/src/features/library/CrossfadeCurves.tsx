/** What stands for the crossfade between two sounds in the library, where the other transitions show two pictures. */
export function CrossfadeCurves() {
  return (
    <svg className="fx__thumb fx__curves" viewBox="0 0 96 54" aria-hidden="true">
      <path d="M0 40C16 14 32 10 48 10H96V54H0Z" />
      <path d="M0 10H48C64 10 80 14 96 40V54H0Z" />
      <path d="M14 42C36 23 56 12 82 12" />
      <path d="M14 12C40 12 60 23 82 42" />
    </svg>
  );
}
