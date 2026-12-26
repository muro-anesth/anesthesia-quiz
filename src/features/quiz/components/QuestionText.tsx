// Preserve authored paragraph breaks without changing existing single-line markup.
export function QuestionText({text}: {text: string}) {
  return text.includes('\n')
    ? <span style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{text}</span>
    : <>{text}</>;
}

export function ChoiceStatus({ selected, correct }: { selected: boolean; correct?: boolean }) {
  if (!selected && !correct) return null;
  let label = "正答";
  if (selected) {
    if (correct === undefined) label = "✓ 選択中";
    else label = correct ? "✓ 選択・正答" : "× 選択";
  }
  return <span style={{ marginRight: 8, fontWeight: 700, whiteSpace: "nowrap" }}>{label}</span>;
}
