// One company's line inside a group section. In its own file (T-316) so the pages that only draw such a line (Calendar, Inbox, Messages, Home's calendar) never import the attention list, which is the one group file that reaches the Reply control.
/** One company's line inside a section: its own name, then its own text. Never a text of two companies. */
export function LaneNotice({ company, children, testId = "group-lane-notice" }: { company: string; children: React.ReactNode; testId?: string }) {
  return (
    <p data-testid={testId} className="text-small text-muted-foreground">
      <span className="font-medium text-foreground">{company}</span>
      {": "}
      {children}
    </p>
  );
}
