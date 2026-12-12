import { redirect } from 'next/navigation';

/**
 * Root route defaults to Romanian (`ro`) per [PDF] p. 3 ("română și engleză, cu româna implicit").
 */
export default function HomePage() {
  redirect('/ro/login');
}
