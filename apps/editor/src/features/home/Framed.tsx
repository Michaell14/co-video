/** What stands in the place of the editor when another page shows it inside of itself. */

/**
 * Whether the page is in a frame of another one. That page could lay something of its own over the
 * editor and have people press buttons they do not see. The collaboration server forbids it with a
 * header. The free page comes from a host that sends no headers of ours, and a policy inside of the
 * page cannot say it, so the page looks for itself.
 */
export const isFramed = (): boolean => window.top !== window.self;

export function Framed() {
  return (
    <div className="splash">
      <div className="splash__title">Tandem opens in a tab of its own</div>
      <p className="splash__text">
        Another page shows it inside of itself here. Your projects are only opened where that page has no hand
        in what you press.
      </p>
      <div className="splash__actions">
        <a className="btn btn--primary" href={location.href} target="_blank" rel="noopener noreferrer">
          Open Tandem
        </a>
      </div>
    </div>
  );
}
