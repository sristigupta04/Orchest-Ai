'use client';

import { useParams } from 'next/navigation';
import { ChatPage } from '@/components/Chat';

export default function OneChatPage() {
  const { id } = useParams<{ id: string }>();
  return <ChatPage id={id} />;
}
