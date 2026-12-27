import { groupIconSvg } from './category-icon.js';
import { applyCategoryPaint, categoryPaint } from './color.js';

export function categoryAvatar(categoryId: string | null | undefined, large = false): HTMLElement {
  const node = document.createElement('div');
  const paint = categoryPaint(categoryId && categoryId !== 'uncategorised' ? categoryId : 'uncategorised');
  node.className = `avatar avatar-cat${large ? ' avatar-lg' : ''}`;
  node.setAttribute('aria-hidden', 'true');
  if (!categoryId || categoryId === 'uncategorised') node.textContent = '?';
  else node.appendChild(groupIconSvg(categoryId));
  applyCategoryPaint(node, paint);
  return node;
}
