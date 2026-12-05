export function element<T extends Element>(
  root: ParentNode,
  selector: string,
): T {
  const match = root.querySelector<T>(selector);
  if (!match) throw new Error(`Missing catalog element: ${selector}`);
  return match;
}
