/** Which page of the guide is open. Anything may open it; the dialog itself stands over every screen. */
import { create } from 'zustand';

export type GuidePage = 'first-edit' | 'with-friends' | 'join' | 'good-to-know';

export const useGuide = create<{ page: GuidePage | null }>(() => ({ page: null }));

export const openGuide = (page: GuidePage = 'first-edit'): void => useGuide.setState({ page });
export const closeGuide = (): void => useGuide.setState({ page: null });
