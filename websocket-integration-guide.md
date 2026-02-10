# OfficeSync WebSocket Integration Guide

## Overview

This guide provides complete instructions for integrating the OfficeSync WebSocket system into the client application. The WebSocket connection enables real-time notifications, user presence tracking, project/task updates, chat functionality, and scheduled reminders.

## Table of Contents

- [Security Features](#security-features)
- [Installation](#installation)
- [Environment Setup](#environment-setup)
- [Socket Client Setup](#socket-client-setup)
- [Authentication & Connection](#authentication--connection)
- [Event Reference](#event-reference)
- [Usage Examples](#usage-examples)
- [Error Handling](#error-handling)
- [Best Practices](#best-practices)

---

## Security Features

The WebSocket implementation includes multiple layers of security:

1. **JWT Authentication**: All WebSocket connections require a valid JWT token. The token is validated on connection and must be included in the auth payload.

2. **Tenant Isolation**: Users automatically join tenant-specific rooms and only receive events for their tenant. The backend enforces tenant-based data segregation.

3. **Room-Based Authorization**:
    - User-specific events are delivered only to that user's room
    - Project/task events require explicit subscription (frontend should only subscribe to authorized resources)
    - Presence events are scoped to the tenant

4. **HTTPS/WSS**: In production, always use secure WebSocket connections (wss://)

---

## Installation

Install the Socket.IO client library:

```bash
npm install socket.io-client
# or
pnpm add socket.io-client
# or
yarn add socket.io-client
```

---

## Environment Setup

Add the following environment variables to your `.env.local` file:

```env
# Backend WebSocket URL
NEXT_PUBLIC_WS_URL=https://api.officesync.staging.saleque.com/
# or for production
NEXT_PUBLIC_WS_URL=https://api.officesync.com

# WebSocket path (default: /ws.io)
NEXT_PUBLIC_WS_PATH=/ws.io
```

**Security Note**: Only use `NEXT_PUBLIC_` prefix for non-sensitive values that need to be accessible in the browser.

---

## Socket Client Setup

### Basic Socket Client (`lib/socket.ts`)

```typescript
import { io, Socket } from 'socket.io-client';

let socket: Socket | null = null;

/**
 * Initialize and return the Socket.IO client
 * @param token - JWT authentication token
 * @returns Socket instance
 */
export function getSocket(token: string): Socket {
  if (!socket || !socket.connected) {
    const wsUrl = process.env.NEXT_PUBLIC_WS_URL || 'https://api.officesync.staging.saleque.com';
    const wsPath = process.env.NEXT_PUBLIC_WS_PATH || '/ws.io';

    socket = io(wsUrl, {
      path: wsPath,
      auth: {
        token: token, // JWT token for authentication
      },
      transports: ['websocket', 'polling'], // Prefer WebSocket, fallback to polling
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: 5,
    });
  }

  return socket;
}

/**
 * Disconnect and cleanup socket connection
 */
export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}

/**
 * Check if socket is connected
 */
export function isSocketConnected(): boolean {
  return socket?.connected ?? false;
}
```

---

## Authentication & Connection

### React Hook for Socket Management (`hooks/useSocket.ts`)

```typescript
'use client';

import { useEffect, useState } from 'react';
import { Socket } from 'socket.io-client';
import { getSocket, disconnectSocket } from '@/lib/socket';
import { useAuth } from '@/hooks/useAuth'; // Your auth hook

export function useSocket() {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const { token, isAuthenticated } = useAuth(); // Get JWT token from your auth system

  useEffect(() => {
    if (!isAuthenticated || !token) {
      return;
    }

    try {
      const socketInstance = getSocket(token);

      // Connection event handlers
      socketInstance.on('connect', () => {
        console.log('WebSocket connected:', socketInstance.id);
        setIsConnected(true);
        setConnectionError(null);
      });

      socketInstance.on('disconnect', (reason) => {
        console.log('WebSocket disconnected:', reason);
        setIsConnected(false);
      });

      socketInstance.on('connect_error', (error) => {
        console.error('WebSocket connection error:', error.message);
        setConnectionError(error.message);
        setIsConnected(false);
      });

      socketInstance.on('connection:acknowledged', (data) => {
        console.log('Connection acknowledged:', data);
        // data contains: { userId, tenantId, timestamp }
      });

      setSocket(socketInstance);

      // Cleanup on unmount
      return () => {
        disconnectSocket();
        setSocket(null);
        setIsConnected(false);
      };
    } catch (error) {
      console.error('Failed to initialize socket:', error);
      setConnectionError('Failed to initialize WebSocket connection');
    }
  }, [token, isAuthenticated]);

  return { socket, isConnected, connectionError };
}
```

---

## Event Reference

### Server-to-Client Events (Listen for these)

#### Connection Events

| Event                     | Description                       | Payload                                                   |
| ------------------------- | --------------------------------- | --------------------------------------------------------- |
| `connect`                 | Socket connected successfully     | N/A                                                       |
| `disconnect`              | Socket disconnected               | `reason: string`                                          |
| `connect_error`           | Connection error occurred         | `error: Error`                                            |
| `connection:acknowledged` | Connection acknowledged by server | `{ userId: string, tenantId: string, timestamp: string }` |

#### Notification Events

| Event                   | Description                      | Payload                                                                            |
| ----------------------- | -------------------------------- | ---------------------------------------------------------------------------------- |
| `notification:new`      | New notification received        | `{ id: string, userId: string, type: string, payload: object, createdAt: string }` |
| `notification:read`     | Notification marked as read      | `{ notificationId: string }`                                                       |
| `notification:all-read` | All notifications marked as read | `{ timestamp: string }`                                                            |

#### Presence Events

| Event              | Description                     | Payload                                                                                            |
| ------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `presence:online`  | User came online                | `{ userId: string, status: 'online', lastSeen: string, displayName?: string, avatarUrl?: string }` |
| `presence:offline` | User went offline               | `{ userId: string, status: 'offline', lastSeen: string }`                                          |
| `presence:status`  | User status changed (away/busy) | `{ userId: string, status: 'online'\|'away'\|'busy', lastSeen: string }`                           |

#### Reminder Events

| Event                | Description                  | Payload                                                                                                                                |
| -------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `reminder:triggered` | Scheduled reminder triggered | `{ id: string, userId: string, type: string, body: string, note?: string, targetType?: string, targetId?: string, triggerAt: string }` |

#### Project Events

| Event                    | Description                 | Payload                                                                                             |
| ------------------------ | --------------------------- | --------------------------------------------------------------------------------------------------- |
| `project:updated`        | Project details updated     | `{ projectId: string, changes: string[], changeDetails: object, actor: UserObject, timestamp: string }`                      |
| `project:member-added`   | Member added to project     | `{ projectId: string, userId: string, role: string, actor: UserObject, timestamp: string }`           |
| `project:member-removed` | Member removed from project | `{ projectId: string, userId: string, actor: UserObject, timestamp: string }`                       |

**Note**: `project:status-changed` event has been removed. Status changes are now included in `project:updated` with `changeDetails`.

#### Task Events

| Event                 | Description               | Payload                                                                                                             |
| --------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `task:updated`        | Task details updated      | `{ taskId: string, projectId: string, changes: string[], changeDetails: object, actor: UserObject, timestamp: string }`                      |
| `task:assigned`       | Task assigned to user     | `{ taskId: string, projectId: string, userId: string, actor: UserObject, timestamp: string }`                      |
| `task:unassigned`     | Task unassigned from user | `{ taskId: string, projectId: string, userId: string, actor: UserObject, timestamp: string }`                    |

**Note**: `task:status-changed` event has been removed. Status changes are now included in `task:updated` with `changeDetails`.

**UserObject Structure**:
```typescript
interface UserObject {
  id: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}
```

**ChangeDetails Structure**:
```typescript
interface ChangeDetails {
  [fieldName: string]: {
    from: any;
    to: any;
  };
}

// Example:
{
  status: { from: "In Progress", to: "Completed" },
  priority: { from: "medium", to: "high" },
  budget: { from: 5000, to: 7500 }
}
```

#### Email Events (via Microsoft Graph Webhook)

**Server-to-Client (Listen for these)**:

| Event        | Description                                  | Payload                                                                                                                                                              |
| ------------ | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email:new`  | New email received via Microsoft Graph       | `{ messageId: string, conversationId: string, from: EmailAddress, subject: string, bodyPreview: string, isRead: boolean, receivedDateTime: string, hasAttachments: boolean }` |

**Payload Types**:
```typescript
interface EmailAddress {
  emailAddress: {
    name: string;
    address: string;
  };
}

interface EmailNewEvent {
  messageId: string;
  conversationId: string;
  from: EmailAddress;
  subject: string;
  bodyPreview: string;
  isRead: boolean;
  receivedDateTime: string; // ISO 8601 timestamp
  hasAttachments: boolean;
}
```

**Note**: Email events are triggered by Microsoft Graph webhook subscriptions. When a new email arrives in the user's inbox, the backend receives a webhook notification and emits this event in real-time. The event includes both a notification (`notification:new` with type `email_new`) and a direct WebSocket event (`email:new`).

#### Chat Events

**Server-to-Client (Listen for these)**:

| Event                  | Description                             | Payload                                                                  |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| `chat:message:new`     | New chat message received               | `MessageResponseDto` (full message object with readByInfo)               |
| `chat:message:updated` | Message edited                          | `MessageResponseDto` (updated message)                                   |
| `chat:message:deleted` | Message deleted                         | `{ messageId: string }`                                                  |
| `chat:typing`          | User is typing in chat                  | `{ chatId: string, userId: string, displayName: string, isTyping: boolean }` |
| `chat:read-receipt`    | Message read by user                    | `{ messageId: string, userId: string, readAt: string }`                 |
| `chat:delivered`       | Message delivered to user               | `{ messageId: string, userId: string, deliveredAt: string }`            |
| `chat:participant-joined`  | User joined group chat             | `{ chatId: string, userId: string, userName: string, timestamp: string }` |
| `chat:participant-left`    | User left group chat               | `{ chatId: string, userId: string, userName: string, timestamp: string }` |

### Client-to-Server Events (Emit these)

#### Presence Management

| Event                       | Description                                | Payload                                | Response                              |
| --------------------------- | ------------------------------------------ | -------------------------------------- | ------------------------------------- |
| `heartbeat`                 | Keep connection alive and refresh presence | N/A                                    | `{ status: 'ok', timestamp: string }` |
| `presence:update-status`    | Update user status                         | `{ status: 'online'\|'away'\|'busy' }` | `{ status: 'ok' }`                    |
| `presence:get-online-users` | Get list of online users in tenant         | N/A                                    | `{ onlineUsers: string[] }`           |

#### Subscription Management

| Event                 | Description                      | Payload                 | Response                                        |
| --------------------- | -------------------------------- | ----------------------- | ----------------------------------------------- |
| `project:subscribe`   | Subscribe to project updates     | `{ projectId: string }` | `{ status: 'subscribed', projectId: string }`   |
| `project:unsubscribe` | Unsubscribe from project updates | `{ projectId: string }` | `{ status: 'unsubscribed', projectId: string }` |
| `task:subscribe`      | Subscribe to task updates        | `{ taskId: string }`    | `{ status: 'subscribed', taskId: string }`      |
| `task:unsubscribe`    | Unsubscribe from task updates    | `{ taskId: string }`    | `{ status: 'unsubscribed', taskId: string }`    |
| `chat:subscribe`      | Subscribe to chat room           | `{ chatId: string }`    | `{ status: 'subscribed', chatId: string, error?: string }` |
| `chat:unsubscribe`    | Unsubscribe from chat room       | `{ chatId: string }`    | `{ status: 'unsubscribed', chatId: string, error?: string }` |

#### Chat-Specific Events

| Event                  | Description                               | Payload                                                       | Response                                                 |
| ---------------------- | ----------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| `chat:message`         | Send a message via WebSocket              | `{ chatId: string, message: SendMessageDto }`                | `{ status: 'ok', message: MessageResponseDto, error?: string }` |
| `chat:typing:start`    | Start typing indicator                    | `{ chatId: string }`                                         | `{ status: 'ok', error?: string }`                       |
| `chat:typing:stop`     | Stop typing indicator                     | `{ chatId: string }`                                         | `{ status: 'ok', error?: string }`                       |
| `chat:delivered`       | Mark message as delivered                 | `{ chatId: string, messageId: string }`                      | `{ status: 'ok', error?: string }`                       |
| `chat:read`            | Mark message as read                      | `{ chatId: string, messageId: string }`                      | `{ status: 'ok', error?: string }`                       |
| `chat:window:open`     | Notify that chat window is open           | `{ chatId: string }`                                         | `{ status: 'ok', error?: string }`                       |
| `chat:window:close`    | Notify that chat window is closed         | `{ chatId: string }`                                         | `{ status: 'ok', error?: string }`                       |

---

## Usage Examples

### Example 1: Notification Listener Component

```typescript
'use client';

import { useEffect, useState } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { toast } from 'sonner'; // or your preferred notification library

interface Notification {
  id: string;
  userId: string;
  type: string;
  payload: {
    title: string;
    message: string;
    [key: string]: any;
  };
  createdAt: string;
}

export function NotificationListener() {
  const { socket, isConnected } = useSocket();
  const [notifications, setNotifications] = useState<Notification[]>([]);

  useEffect(() => {
    if (!socket || !isConnected) return;

    // Listen for new notifications
    socket.on('notification:new', (notification: Notification) => {
      console.log('New notification:', notification);

      // Add to state
      setNotifications((prev) => [notification, ...prev]);

      // Show toast notification
      toast.success(notification.payload.title, {
        description: notification.payload.message,
      });
    });

    // Listen for notification read events
    socket.on('notification:read', ({ notificationId }) => {
      setNotifications((prev) => prev.map((n) => (n.id === notificationId ? { ...n, isRead: true } : n)));
    });

    // Listen for all notifications marked as read
    socket.on('notification:all-read', () => {
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    });

    // Cleanup
    return () => {
      socket.off('notification:new');
      socket.off('notification:read');
      socket.off('notification:all-read');
    };
  }, [socket, isConnected]);

  return null; // This is a listener component, no UI
}
```

### Example 2: User Presence Tracker

```typescript
'use client';

import { useEffect, useState } from 'react';
import { useSocket } from '@/hooks/useSocket';

interface PresenceData {
  userId: string;
  status: 'online' | 'offline' | 'away' | 'busy';
  lastSeen: string;
  displayName?: string;
  avatarUrl?: string;
}

export function useUserPresence() {
  const { socket, isConnected } = useSocket();
  const [onlineUsers, setOnlineUsers] = useState<Map<string, PresenceData>>(new Map());

  useEffect(() => {
    if (!socket || !isConnected) return;

    // Get initial online users
    socket.emit('presence:get-online-users', (response: { onlineUsers: string[] }) => {
      console.log('Online users:', response.onlineUsers);
      // Note: This returns user IDs only. Fetch full user details from API if needed.
    });

    // Listen for user coming online
    socket.on('presence:online', (data: PresenceData) => {
      setOnlineUsers((prev) => {
        const updated = new Map(prev);
        updated.set(data.userId, data);
        return updated;
      });
    });

    // Listen for user going offline
    socket.on('presence:offline', (data: PresenceData) => {
      setOnlineUsers((prev) => {
        const updated = new Map(prev);
        updated.set(data.userId, { ...data, status: 'offline' });
        return updated;
      });
    });

    // Listen for status changes
    socket.on('presence:status', (data: PresenceData) => {
      setOnlineUsers((prev) => {
        const updated = new Map(prev);
        updated.set(data.userId, data);
        return updated;
      });
    });

    // Send heartbeat every 30 seconds
    const heartbeatInterval = setInterval(() => {
      socket.emit('heartbeat');
    }, 30000);

    // Cleanup
    return () => {
      socket.off('presence:online');
      socket.off('presence:offline');
      socket.off('presence:status');
      clearInterval(heartbeatInterval);
    };
  }, [socket, isConnected]);

  // Update own status
  const updateStatus = (status: 'online' | 'away' | 'busy') => {
    if (socket && isConnected) {
      socket.emit('presence:update-status', { status });
    }
  };

  return {
    onlineUsers,
    updateStatus,
    isUserOnline: (userId: string) => onlineUsers.get(userId)?.status === 'online',
  };
}
```

### Example 3: Project Subscription (Enhanced)

```typescript
'use client';

import { useEffect, useState } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { toast } from 'sonner';

interface UserObject {
  id: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}

interface ChangeDetails {
  [fieldName: string]: {
    from: any;
    to: any;
  };
}

interface ProjectUpdate {
  projectId: string;
  changes: string[]; // Array of field names that changed
  changeDetails: ChangeDetails; // Old/new values for each change
  actor: UserObject; // User who made the change
  timestamp: string;
}

export function useProjectSubscription(projectId: string | null) {
  const { socket, isConnected } = useSocket();
  const [updates, setUpdates] = useState<ProjectUpdate[]>([]);

  useEffect(() => {
    if (!socket || !isConnected || !projectId) return;

    // Subscribe to project updates
    socket.emit('project:subscribe', { projectId }, (response) => {
      console.log('Subscribed to project:', response);
    });

    // Listen for project updates (includes status changes)
    socket.on('project:updated', (update: ProjectUpdate) => {
      if (update.projectId === projectId) {
        console.log('Project updated:', update);
        setUpdates((prev) => [update, ...prev]);

        // Show toast notification with actor and changes
        const changesText = update.changes.join(', ');
        toast.info(`${update.actor.displayName} updated project`, {
          description: `Changed: ${changesText}`,
        });

        // Check if status changed
        if (update.changes.includes('status')) {
          const { from, to } = update.changeDetails.status;
          console.log(`Status changed from "${from}" to "${to}"`);
          // Update UI accordingly - e.g., show status badge animation
        }

        // Optionally refetch project data from API
        // refetchProject(projectId);
      }
    });

    socket.on('project:member-added', (event) => {
      if (event.projectId === projectId) {
        console.log('Member added:', event.actor.displayName);
        toast.success(`${event.actor.displayName} added a team member`);
      }
    });

    socket.on('project:member-removed', (event) => {
      if (event.projectId === projectId) {
        console.log('Member removed by:', event.actor.displayName);
      }
    });

    // Cleanup
    return () => {
      socket.emit('project:unsubscribe', { projectId });
      socket.off('project:updated');
      socket.off('project:member-added');
      socket.off('project:member-removed');
    };
  }, [socket, isConnected, projectId]);

  return { updates };
}
```

### Example 4: Task Subscription (Enhanced)

```typescript
'use client';

import { useEffect } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { useQueryClient } from '@tanstack/react-query'; // If using React Query
import { toast } from 'sonner';

interface UserObject {
  id: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}

interface ChangeDetails {
  [fieldName: string]: {
    from: any;
    to: any;
  };
}

interface TaskUpdate {
  taskId: string;
  projectId: string;
  changes: string[];
  changeDetails: ChangeDetails;
  actor: UserObject;
  timestamp: string;
}

export function useTaskSubscription(taskId: string | null) {
  const { socket, isConnected } = useSocket();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!socket || !isConnected || !taskId) return;

    // Subscribe to task updates
    socket.emit('task:subscribe', { taskId }, (response) => {
      console.log('Subscribed to task:', response);
    });

    // Listen for task updates (includes status changes)
    socket.on('task:updated', (update: TaskUpdate) => {
      if (update.taskId === taskId) {
        console.log('Task updated:', update);
        console.log('Changed fields:', update.changes);
        console.log('Change details:', update.changeDetails);
        console.log('Updated by:', update.actor.displayName);

        // Show notification with actor info
        const changesText = update.changes.join(', ');
        toast.info(`${update.actor.displayName} updated task`, {
          description: `Changed: ${changesText}`,
        });

        // Check specific changes and update UI optimistically
        if (update.changes.includes('status')) {
          const { from, to } = update.changeDetails.status;
          console.log(`Status: "${from}" → "${to}"`);
          // Update status badge immediately without API call
        }

        if (update.changes.includes('priority')) {
          const { from, to } = update.changeDetails.priority;
          console.log(`Priority: "${from}" → "${to}"`);
        }

        // Invalidate React Query cache to refetch task
        queryClient.invalidateQueries(['task', taskId]);
        queryClient.invalidateQueries(['tasks', update.projectId]);
      }
    });

    socket.on('task:assigned', (update) => {
      if (update.taskId === taskId) {
        console.log('Task assigned by:', update.actor.displayName);
        toast.success(`${update.actor.displayName} assigned this task`);
        queryClient.invalidateQueries(['task', taskId]);
      }
    });

    socket.on('task:unassigned', (update) => {
      if (update.taskId === taskId) {
        console.log('Task unassigned by:', update.actor.displayName);
        queryClient.invalidateQueries(['task', taskId]);
      }
    });

    // Cleanup
    return () => {
      socket.emit('task:unsubscribe', { taskId });
      socket.off('task:updated');
      socket.off('task:assigned');
      socket.off('task:unassigned');
    };
  }, [socket, isConnected, taskId, queryClient]);
}
```

### Example 5: Reminder Handler

```typescript
'use client';

import { useEffect } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

interface Reminder {
  id: string;
  userId: string;
  type: string;
  body: string;
  note?: string;
  targetType?: string;
  targetId?: string;
  triggerAt: string;
}

export function ReminderListener() {
  const { socket, isConnected } = useSocket();
  const router = useRouter();

  useEffect(() => {
    if (!socket || !isConnected) return;

    socket.on('reminder:triggered', (reminder: Reminder) => {
      console.log('Reminder triggered:', reminder);

      // Show toast with action button
      toast.info('Reminder', {
        description: reminder.body,
        action: reminder.targetId
          ? {
              label: 'View',
              onClick: () => {
                // Navigate to the target (project, task, etc.)
                if (reminder.targetType === 'project') {
                  router.push(`/projects/${reminder.targetId}`);
                } else if (reminder.targetType === 'task') {
                  router.push(`/tasks/${reminder.targetId}`);
                }
              },
            }
          : undefined,
        duration: 10000, // Show for 10 seconds
      });

      // Optionally play notification sound
      // new Audio('/notification.mp3').play();
    });

    return () => {
      socket.off('reminder:triggered');
    };
  }, [socket, isConnected, router]);

  return null;
}
```

### Example 6: Email Notification Listener (Microsoft Graph Webhook)

```typescript
'use client';

import { useEffect, useState } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

interface EmailAddress {
  emailAddress: {
    name: string;
    address: string;
  };
}

interface EmailNewEvent {
  messageId: string;
  conversationId: string;
  from: EmailAddress;
  subject: string;
  bodyPreview: string;
  isRead: boolean;
  receivedDateTime: string;
  hasAttachments: boolean;
}

export function EmailListener() {
  const { socket, isConnected } = useSocket();
  const router = useRouter();
  const [unreadEmails, setUnreadEmails] = useState<EmailNewEvent[]>([]);

  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleNewEmail = (email: EmailNewEvent) => {
      console.log('New email received:', email);

      // Add to unread list
      setUnreadEmails((prev) => [email, ...prev]);

      // Show toast notification
      const senderName = email.from.emailAddress.name || email.from.emailAddress.address;
      const hasAttachment = email.hasAttachments ? '📎 ' : '';
      
      toast.info(`${hasAttachment}New email from ${senderName}`, {
        description: `${email.subject}\n${email.bodyPreview.substring(0, 80)}...`,
        action: {
          label: 'View',
          onClick: () => {
            // Navigate to email inbox/message
            router.push(`/emails/${email.messageId}`);
          },
        },
        duration: 10000, // Show for 10 seconds
      });

      // Play notification sound (optional)
      // const audio = new Audio('/notification-sound.mp3');
      // audio.play().catch((err) => console.log('Audio playback failed:', err));

      // Show browser notification if permission granted
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(`New email from ${senderName}`, {
          body: email.subject,
          icon: '/email-icon.png',
          badge: '/badge-icon.png',
          tag: email.conversationId, // Group by conversation
        });
      }
    };

    socket.on('email:new', handleNewEmail);

    return () => {
      socket.off('email:new', handleNewEmail);
    };
  }, [socket, isConnected, router]);

  // Optional: Display unread email badge
  return (
    <div className="relative">
      {unreadEmails.length > 0 && (
        <div className="absolute -top-2 -right-2 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center">
          {unreadEmails.length}
        </div>
      )}
    </div>
  );
}
```

#### Advanced Email Hook with Conversation Tracking

```typescript
'use client';

import { useEffect, useState, useCallback } from 'react';
import { useSocket } from '@/hooks/useSocket';

interface EmailNewEvent {
  messageId: string;
  conversationId: string;
  from: {
    emailAddress: {
      name: string;
      address: string;
    };
  };
  subject: string;
  bodyPreview: string;
  isRead: boolean;
  receivedDateTime: string;
  hasAttachments: boolean;
}

interface EmailStats {
  totalUnread: number;
  unreadByConversation: Map<string, number>;
  recentEmails: EmailNewEvent[];
}

export function useEmailNotifications() {
  const { socket, isConnected } = useSocket();
  const [stats, setStats] = useState<EmailStats>({
    totalUnread: 0,
    unreadByConversation: new Map(),
    recentEmails: [],
  });

  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleNewEmail = (email: EmailNewEvent) => {
      setStats((prev) => {
        const updatedConversations = new Map(prev.unreadByConversation);
        const currentCount = updatedConversations.get(email.conversationId) || 0;
        updatedConversations.set(email.conversationId, currentCount + 1);

        return {
          totalUnread: prev.totalUnread + 1,
          unreadByConversation: updatedConversations,
          recentEmails: [email, ...prev.recentEmails].slice(0, 10), // Keep last 10
        };
      });
    };

    socket.on('email:new', handleNewEmail);

    return () => {
      socket.off('email:new', handleNewEmail);
    };
  }, [socket, isConnected]);

  const markConversationAsRead = useCallback((conversationId: string) => {
    setStats((prev) => {
      const updatedConversations = new Map(prev.unreadByConversation);
      const count = updatedConversations.get(conversationId) || 0;
      updatedConversations.delete(conversationId);

      return {
        ...prev,
        totalUnread: Math.max(0, prev.totalUnread - count),
        unreadByConversation: updatedConversations,
      };
    });
  }, []);

  const clearAllUnread = useCallback(() => {
    setStats({
      totalUnread: 0,
      unreadByConversation: new Map(),
      recentEmails: [],
    });
  }, []);

  return {
    ...stats,
    markConversationAsRead,
    clearAllUnread,
  };
}
```

#### Email Notification Component

```typescript
'use client';

import { useEmailNotifications } from '@/hooks/useEmailNotifications';
import { useRouter } from 'next/navigation';

export function EmailNotificationBadge() {
  const { totalUnread, recentEmails } = useEmailNotifications();
  const router = useRouter();

  if (totalUnread === 0) {
    return null;
  }

  return (
    <div className="relative">
      <button
        onClick={() => router.push('/emails')}
        className="relative p-2 hover:bg-gray-100 rounded-lg"
      >
        📧
        <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs font-bold rounded-full min-w-5 h-5 flex items-center justify-center px-1">
          {totalUnread > 99 ? '99+' : totalUnread}
        </span>
      </button>

      {/* Tooltip/Dropdown with recent emails */}
      <div className="absolute right-0 mt-2 w-80 bg-white shadow-xl rounded-lg border hidden group-hover:block">
        <div className="p-4">
          <h3 className="font-semibold mb-2">Recent Emails ({totalUnread} unread)</h3>
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {recentEmails.slice(0, 5).map((email) => (
              <div
                key={email.messageId}
                className="p-2 hover:bg-gray-50 rounded cursor-pointer"
                onClick={() => router.push(`/emails/${email.messageId}`)}
              >
                <p className="font-medium text-sm">
                  {email.from.emailAddress.name || email.from.emailAddress.address}
                </p>
                <p className="text-xs text-gray-600 truncate">{email.subject}</p>
                <p className="text-xs text-gray-400">
                  {new Date(email.receivedDateTime).toLocaleTimeString()}
                </p>
              </div>
            ))}
          </div>
          <button
            onClick={() => router.push('/emails')}
            className="w-full mt-2 py-2 text-sm text-blue-600 hover:bg-blue-50 rounded"
          >
            View All Emails →
          </button>
        </div>
      </div>
    </div>
  );
}
```

### Example 7: Real-Time Chat Integration (Complete Implementation)

#### Chat Hook (`hooks/useChat.ts`)

```typescript
'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { toast } from 'sonner';

interface MessageResponseDto {
  id: string;
  chatId: string;
  senderId: string;
  sender: {
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
  };
  body: string;
  attachments: string[];
  deliveredTo: string[];
  readBy: string[];
  readByInfo: {
    readByUsers: Array<{ id: string; displayName: string }>;
    isReadByAll: boolean;
  };
  clientId?: string | null;
  replyToMessageId?: string | null;
  replyTo?: MessageResponseDto | null;
  isEdited: boolean;
  editedAt: string | null;
  metadata?: any;
  createdAt: string;
  updatedAt: string;
}

interface TypingUser {
  userId: string;
  displayName: string;
}

export function useChat(chatId: string | null, currentUserId: string) {
  const { socket, isConnected } = useSocket();
  const [messages, setMessages] = useState<MessageResponseDto[]>([]);
  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Subscribe to chat room
  useEffect(() => {
    if (!socket || !isConnected || !chatId) return;

    socket.emit('chat:subscribe', { chatId }, (response) => {
      if (response.status === 'subscribed') {
        console.log('Subscribed to chat:', chatId);
        setIsSubscribed(true);
      } else if (response.error) {
        toast.error('Failed to join chat', { description: response.error });
      }
    });

    // Notify that chat window is open (disables push notifications)
    socket.emit('chat:window:open', { chatId });

    return () => {
      socket.emit('chat:unsubscribe', { chatId });
      socket.emit('chat:window:close', { chatId });
      setIsSubscribed(false);
    };
  }, [socket, isConnected, chatId]);

  // Listen for new messages
  useEffect(() => {
    if (!socket || !isConnected || !chatId) return;

    const handleNewMessage = (message: MessageResponseDto) => {
      if (message.chatId === chatId) {
        setMessages((prev) => {
          // Avoid duplicates
          if (prev.some((m) => m.id === message.id)) {
            return prev;
          }
          return [...prev, message];
        });

        // Auto-scroll to bottom (implement in component)
        // Show toast for other users' messages
        if (message.senderId !== currentUserId) {
          toast.info(`${message.sender.displayName}`, {
            description: message.body.substring(0, 50) + (message.body.length > 50 ? '...' : ''),
          });
        }
      }
    };

    const handleMessageUpdated = (message: MessageResponseDto) => {
      if (message.chatId === chatId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === message.id ? message : m))
        );
      }
    };

    const handleMessageDeleted = ({ messageId }: { messageId: string }) => {
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    };

    const handleTyping = (data: { chatId: string; userId: string; displayName: string; isTyping: boolean }) => {
      if (data.chatId === chatId && data.userId !== currentUserId) {
        setTypingUsers((prev) => {
          if (data.isTyping) {
            // Add user to typing list
            if (!prev.some((u) => u.userId === data.userId)) {
              return [...prev, { userId: data.userId, displayName: data.displayName }];
            }
            return prev;
          } else {
            // Remove user from typing list
            return prev.filter((u) => u.userId !== data.userId);
          }
        });

        // Auto-remove after 4 seconds
        setTimeout(() => {
          setTypingUsers((prev) => prev.filter((u) => u.userId !== data.userId));
        }, 4000);
      }
    };

    const handleReadReceipt = ({ messageId, userId }: { messageId: string; userId: string; readAt: string }) => {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id === messageId) {
            return {
              ...m,
              readBy: [...(m.readBy || []), userId],
              readByInfo: {
                ...m.readByInfo,
                readByUsers: [...m.readByInfo.readByUsers, { id: userId, displayName: 'User' }], // Fetch name from API if needed
              },
            };
          }
          return m;
        })
      );
    };

    socket.on('chat:message:new', handleNewMessage);
    socket.on('chat:message:updated', handleMessageUpdated);
    socket.on('chat:message:deleted', handleMessageDeleted);
    socket.on('chat:typing', handleTyping);
    socket.on('chat:read-receipt', handleReadReceipt);

    return () => {
      socket.off('chat:message:new', handleNewMessage);
      socket.off('chat:message:updated', handleMessageUpdated);
      socket.off('chat:message:deleted', handleMessageDeleted);
      socket.off('chat:typing', handleTyping);
      socket.off('chat:read-receipt', handleReadReceipt);
    };
  }, [socket, isConnected, chatId, currentUserId]);

  // Send message via WebSocket
  const sendMessage = useCallback(
    async (body: string, attachments: string[] = [], replyToMessageId?: string) => {
      if (!socket || !isConnected || !chatId) {
        toast.error('Cannot send message', { description: 'Not connected to chat' });
        return;
      }

      const clientId = `${currentUserId}-${Date.now()}-${Math.random()}`;

      socket.emit(
        'chat:message',
        {
          chatId,
          message: {
            body,
            attachments,
            replyToMessageId,
            clientId,
          },
        },
        (response) => {
          if (response.status === 'ok' && response.message) {
            // Message sent successfully
            // It will appear via chat:message:new event
            console.log('Message sent:', response.message.id);
          } else if (response.error) {
            toast.error('Failed to send message', { description: response.error });
          }
        }
      );
    },
    [socket, isConnected, chatId, currentUserId]
  );

  // Start typing indicator
  const startTyping = useCallback(() => {
    if (!socket || !isConnected || !chatId) return;

    // Clear existing timeout
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    socket.emit('chat:typing:start', { chatId });

    // Auto-stop after 3 seconds
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit('chat:typing:stop', { chatId });
    }, 3000);
  }, [socket, isConnected, chatId]);

  // Stop typing indicator
  const stopTyping = useCallback(() => {
    if (!socket || !isConnected || !chatId) return;

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }

    socket.emit('chat:typing:stop', { chatId });
  }, [socket, isConnected, chatId]);

  // Mark message as read
  const markAsRead = useCallback(
    (messageId: string) => {
      if (!socket || !isConnected || !chatId) return;

      socket.emit('chat:read', { chatId, messageId });
    },
    [socket, isConnected, chatId]
  );

  return {
    messages,
    setMessages, // For loading initial messages from REST API
    typingUsers,
    isSubscribed,
    sendMessage,
    startTyping,
    stopTyping,
    markAsRead,
  };
}
```

#### Chat Component Example

```typescript
'use client';

import { useEffect, useRef, useState } from 'react';
import { useChat } from '@/hooks/useChat';
import { useAuth } from '@/hooks/useAuth';

interface ChatWindowProps {
  chatId: string;
  onClose: () => void;
}

export function ChatWindow({ chatId, onClose }: ChatWindowProps) {
  const { user } = useAuth();
  const {
    messages,
    setMessages,
    typingUsers,
    isSubscribed,
    sendMessage,
    startTyping,
    stopTyping,
  } = useChat(chatId, user.id);
  
  const [messageInput, setMessageInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load initial messages from REST API
  useEffect(() => {
    async function loadMessages() {
      const response = await fetch(`/api/chats/${chatId}/messages?limit=50`, {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` },
      });
      const data = await response.json();
      setMessages(data.messages.reverse()); // Newest first from API, reverse for display
    }

    loadMessages();
  }, [chatId, setMessages]);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Handle input change with typing indicator
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setMessageInput(e.target.value);
    
    if (e.target.value.length > 0) {
      startTyping();
    } else {
      stopTyping();
    }
  };

  // Handle send message
  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    
    if (messageInput.trim().length === 0) return;

    sendMessage(messageInput.trim());
    setMessageInput('');
    stopTyping();
    inputRef.current?.focus();
  };

  // Handle input blur (stop typing)
  const handleInputBlur = () => {
    stopTyping();
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b">
        <h2 className="font-semibold">Chat</h2>
        <button onClick={onClose} className="text-gray-500 hover:text-gray-700">
          ✕
        </button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((message) => (
          <div
            key={message.id}
            className={`flex ${
              message.senderId === user.id ? 'justify-end' : 'justify-start'
            }`}
          >
            <div
              className={`max-w-[70%] rounded-lg p-3 ${
                message.senderId === user.id
                  ? 'bg-blue-500 text-white'
                  : 'bg-gray-200 text-gray-900'
              }`}
            >
              {message.senderId !== user.id && (
                <p className="text-xs font-semibold mb-1">
                  {message.sender.displayName}
                </p>
              )}
              <p className="break-words">{message.body}</p>
              <div className="flex items-center justify-between mt-2 text-xs opacity-75">
                <span>
                  {new Date(message.createdAt).toLocaleTimeString('en-US', {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </span>
                {message.senderId === user.id && message.readByInfo && (
                  <span>
                    {message.readByInfo.isReadByAll
                      ? '✓✓ Read by all'
                      : message.readByInfo.readByUsers.length > 0
                      ? `✓✓ Read by ${message.readByInfo.readByUsers.map((u) => u.displayName).join(', ')}`
                      : '✓ Delivered'}
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      {/* Typing indicator */}
      {typingUsers.length > 0 && (
        <div className="px-4 py-2 text-sm text-gray-500 italic">
          {typingUsers.map((u) => u.displayName).join(', ')} {typingUsers.length === 1 ? 'is' : 'are'} typing...
        </div>
      )}

      {/* Input */}
      <form onSubmit={handleSend} className="p-4 border-t">
        <div className="flex gap-2">
          <input
            ref={inputRef}
            type="text"
            value={messageInput}
            onChange={handleInputChange}
            onBlur={handleInputBlur}
            placeholder="Type a message..."
            className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            disabled={!isSubscribed}
          />
          <button
            type="submit"
            disabled={!isSubscribed || messageInput.trim().length === 0}
            className="px-6 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
```

#### Opening Direct Chat (Auto-create)

```typescript
'use client';

import { useState } from 'react';
import { ChatWindow } from '@/components/chat-window';
import { toast } from 'sonner';

export function MembersList({ members }: { members: Array<{ id: string; displayName: string }> }) {
  const [activeChatId, setActiveChatId] = useState<string | null>(null);

  const openDirectChat = async (otherUserId: string) => {
    try {
      // Auto-create or get existing direct chat
      const response = await fetch(`/api/chats/direct/${otherUserId}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error('Failed to open chat');
      }

      const chat = await response.json();
      setActiveChatId(chat.id);
    } catch (error) {
      toast.error('Failed to open chat');
    }
  };

  return (
    <div>
      <ul>
        {members.map((member) => (
          <li key={member.id}>
            <button onClick={() => openDirectChat(member.id)}>
              💬 Chat with {member.displayName}
            </button>
          </li>
        ))}
      </ul>

      {activeChatId && (
        <div className="fixed bottom-4 right-4 w-96 h-[600px] bg-white shadow-xl rounded-lg">
          <ChatWindow chatId={activeChatId} onClose={() => setActiveChatId(null)} />
        </div>
      )}
    </div>
  );
}
```

### Example 7: Global Socket Provider (Recommended)

```typescript
'use client';

import { createContext, useContext, ReactNode } from 'react';
import { useSocket } from '@/hooks/useSocket';
import { Socket } from 'socket.io-client';

interface SocketContextValue {
  socket: Socket | null;
  isConnected: boolean;
  connectionError: string | null;
}

const SocketContext = createContext<SocketContextValue | null>(null);

export function SocketProvider({ children }: { children: ReactNode }) {
  const socketData = useSocket();

  return (
    <SocketContext.Provider value={socketData}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocketContext() {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocketContext must be used within SocketProvider');
  }
  return context;
}
```

**Usage in Layout:**

```typescript
// app/layout.tsx or app/(dashboard)/layout.tsx
import { SocketProvider } from '@/providers/socket-provider';
import { NotificationListener } from '@/components/notification-listener';
import { ReminderListener } from '@/components/reminder-listener';
import { EmailListener } from '@/components/email-listener';

export default function DashboardLayout({ children }) {
  return (
    <SocketProvider>
      {/* Global WebSocket event listeners */}
      <NotificationListener />
      <ReminderListener />
      <EmailListener /> {/* Listens for real-time email webhooks */}
      {children}
    </SocketProvider>
  );
}
```

**Recommended Header Component:**

```typescript
// components/header.tsx
import { EmailNotificationBadge } from '@/components/email-notification-badge';
import { NotificationBadge } from '@/components/notification-badge';

export function Header() {
  return (
    <header className="flex items-center justify-between p-4 border-b">
      <h1>OfficeSync</h1>
      <div className="flex items-center gap-4">
        <EmailNotificationBadge /> {/* Real-time email counter */}
        <NotificationBadge />      {/* General notifications */}
      </div>
    </header>
  );
}
```

---

## Error Handling

### Connection Error Handling

```typescript
'use client';

import { useEffect, useState } from 'react';
import { useSocket } from '@/hooks/useSocket';

export function ConnectionStatus() {
  const { socket, isConnected, connectionError } = useSocket();
  const [reconnectAttempts, setReconnectAttempts] = useState(0);

  useEffect(() => {
    if (!socket) return;

    socket.on('reconnect_attempt', (attemptNumber) => {
      console.log('Reconnection attempt:', attemptNumber);
      setReconnectAttempts(attemptNumber);
    });

    socket.on('reconnect', (attemptNumber) => {
      console.log('Reconnected after', attemptNumber, 'attempts');
      setReconnectAttempts(0);
    });

    socket.on('reconnect_failed', () => {
      console.error('Reconnection failed after maximum attempts');
    });

    return () => {
      socket.off('reconnect_attempt');
      socket.off('reconnect');
      socket.off('reconnect_failed');
    };
  }, [socket]);

  if (connectionError) {
    return (
      <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded">
        <p className="font-bold">Connection Error</p>
        <p>{connectionError}</p>
      </div>
    );
  }

  if (!isConnected && reconnectAttempts > 0) {
    return (
      <div className="bg-yellow-100 border border-yellow-400 text-yellow-700 px-4 py-3 rounded">
        <p>Reconnecting... (Attempt {reconnectAttempts})</p>
      </div>
    );
  }

  if (!isConnected) {
    return (
      <div className="bg-gray-100 border border-gray-400 text-gray-700 px-4 py-3 rounded">
        <p>Connecting to real-time services...</p>
      </div>
    );
  }

  return null; // Connected - no need to show status
}
```

---

## Best Practices

### 1. Token Management

```typescript
// Always refresh token before expiration
useEffect(() => {
  const checkTokenExpiration = async () => {
    const tokenExpiresAt = getTokenExpiration(); // Your auth logic
    const now = Date.now();
    const timeUntilExpiry = tokenExpiresAt - now;

    if (timeUntilExpiry < 5 * 60 * 1000) {
      // Less than 5 minutes
      const newToken = await refreshAccessToken();

      // Reconnect socket with new token
      disconnectSocket();
      getSocket(newToken);
    }
  };

  const interval = setInterval(checkTokenExpiration, 60000); // Check every minute
  return () => clearInterval(interval);
}, []);
```

### 2. Cleanup Subscriptions

Always unsubscribe from events and rooms when components unmount:

```typescript
useEffect(() => {
  // Subscribe
  socket.emit('project:subscribe', { projectId });
  socket.on('project:updated', handleUpdate);

  // Cleanup
  return () => {
    socket.emit('project:unsubscribe', { projectId });
    socket.off('project:updated', handleUpdate);
  };
}, [projectId]);
```

### 3. Debounce Frequent Events

For events that fire frequently (like typing indicators), use debouncing:

```typescript
import { debounce } from 'lodash';

const emitTyping = debounce((chatId: string) => {
  socket.emit('chat:typing', { chatId });
}, 500);
```

### 4. Handle Offline Mode

```typescript
useEffect(() => {
  const handleOnline = () => {
    console.log('Browser came online, reconnecting socket...');
    if (socket && !socket.connected) {
      socket.connect();
    }
  };

  const handleOffline = () => {
    console.log('Browser went offline');
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  };
}, [socket]);
```

### 5. Logging in Development

```typescript
if (process.env.NODE_ENV === 'development') {
  socket.onAny((event, ...args) => {
    console.log(`[Socket Event] ${event}`, args);
  });
}
```

### 6. Security Checklist

- ✅ Always use HTTPS/WSS in production
- ✅ Never log or expose JWT tokens
- ✅ Validate all incoming event data
- ✅ Only subscribe to resources the user has access to
- ✅ Implement token refresh logic
- ✅ Handle authentication errors gracefully
- ✅ Use environment variables for configuration
- ✅ Implement rate limiting on client side for emitted events
- ✅ Clear sensitive data on logout/disconnect

---

## Notification Types Reference

The following notification types are sent via `notification:new` event:

### Project Notifications

- `project_assigned` - User assigned to a project
- `project_lead_assigned` - User assigned as project lead
- `project_updated` - Project details updated
- `project_status_changed` - Project status changed
- `project_comment` - New comment on project

### Task Notifications

- `task_assigned` - User assigned to a task
- `task_updated` - Task details updated
- `task_status_changed` - Task status changed
- `task_comment` - New comment on task

### Mention Notifications

- `mention` - User mentioned in a comment/note

### Reminder Notifications

- `reminder` - Scheduled reminder triggered

### Email Notifications (via Microsoft Graph Webhook)

- `email_new` - New email received via Microsoft Graph webhook
  - **Note**: This creates both a `notification:new` event (stored notification) and an `email:new` WebSocket event (real-time)
  - Triggered when Microsoft Graph sends a webhook notification for new mail
  - Includes full email metadata (sender, subject, preview, attachments, etc.)
  - Automatically checks for pending reminders and marks them as complete if reply received

**Integration Details**:
- Requires active Microsoft Graph mail webhook subscription
- Backend processes webhook at `/api/integrations/webhook/graph`
- Emits to user-specific room: `user:{userId}`
- No client-side event emission needed (webhook-driven)

### Calendar Notifications

- `calendar_event` - New calendar event
- `calendar_event_updated` - Calendar event updated

### Team Notifications

- `team_invite` - Invited to join team
- `team_member_added` - New member added to team
- `team_member_removed` - Member removed from team

### Chat Notifications

- `chat_message` - New chat message (when not in chat room)

### File Notifications

- `file_uploaded` - New file uploaded to project/task

---

## Testing WebSocket Connection

Use this component to test your WebSocket connection:

```typescript
'use client';

import { useSocketContext } from '@/providers/socket-provider';

export function SocketDebugPanel() {
  const { socket, isConnected, connectionError } = useSocketContext();

  if (process.env.NODE_ENV !== 'development') {
    return null;
  }

  return (
    <div className="fixed bottom-4 right-4 bg-black text-white p-4 rounded-lg shadow-lg max-w-sm">
      <h3 className="font-bold mb-2">WebSocket Debug</h3>
      <div className="space-y-1 text-sm">
        <p>Status: {isConnected ? '🟢 Connected' : '🔴 Disconnected'}</p>
        <p>Socket ID: {socket?.id || 'N/A'}</p>
        {connectionError && (
          <p className="text-red-300">Error: {connectionError}</p>
        )}
      </div>

      <div className="mt-4 space-y-2">
        <button
          onClick={() => socket?.emit('heartbeat')}
          className="bg-blue-600 px-3 py-1 rounded text-xs"
        >
          Send Heartbeat
        </button>
        <button
          onClick={() => socket?.emit('presence:get-online-users')}
          className="bg-green-600 px-3 py-1 rounded text-xs ml-2"
        >
          Get Online Users
        </button>
      </div>
    </div>
  );
}
```

---

## Support

For issues or questions:

<!-- 1. Check the backend logs for WebSocket errors -->
2. Verify JWT token is valid and not expired
3. Ensure environment variables are correctly set
4. Check browser console for connection errors
5. Verify CORS settings in backend match frontend URL

---

## Enhanced Notification System (v2.0.0)

### Key Changes

1. **Actor Objects**: All events now include full user objects instead of just user IDs
   - Includes: `id`, `displayName`, `email`, `avatarUrl`
   - No need to fetch user details separately

2. **Complete Change Tracking**: Events include detailed change information
   - `changes`: Array of field names that changed
   - `changeDetails`: Object with `{from, to}` values for each change
   - Track ALL field changes, not just "significant" ones

3. **Removed Separate Status Events**:
   - `project:status-changed` (removed)
   - `task:status-changed` (removed)
   - Status changes now in `project:updated` and `task:updated` with full change details

4. **Contextual Messages**: Notification messages now include actor names
   - Example: "John Doe updated project 'Website'" instead of "Project updated"

### Migration Guide

**Before (v1.0.0)**:
```typescript
socket.on('project:updated', (update) => {
  // update.updatedBy is just a user ID string
  console.log('Updated by:', update.updatedBy);
  console.log('Changes:', update.changes); // Simple object
});

socket.on('project:status-changed', (update) => {
  console.log('Status changed:', update.oldStatus, '->', update.newStatus);
});
```

**After (v2.0.0)**:
```typescript
socket.on('project:updated', (update) => {
  // update.actor is full user object
  console.log('Updated by:', update.actor.displayName);
  console.log('Changed fields:', update.changes); // ['status', 'priority']
  console.log('Change details:', update.changeDetails);
  // {
  //   status: { from: "In Progress", to: "Completed" },
  //   priority: { from: "medium", to: "high" }
  // }
  
  // Status changes are included here now
  if (update.changes.includes('status')) {
    const { from, to } = update.changeDetails.status;
    console.log(`Status: ${from} → ${to}`);
  }
});

// No need for separate status-changed listener anymore
```

### Benefits

1. **Reduced API Calls**: No need to fetch user details separately
2. **Richer UI**: Show user avatars and names immediately
3. **Better UX**: Clear attribution for all changes
4. **Optimistic Updates**: Update UI immediately with changeDetails
5. **Simplified Code**: One event instead of multiple for status changes

### TypeScript Interfaces

```typescript
// User object included in all events
interface ActorUser {
  id: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}

// Change details for updated events
interface ChangeDetails {
  [fieldName: string]: {
    from: any;
    to: any;
  };
}

// Enhanced project update event
interface ProjectUpdateEvent {
  projectId: string;
  changes: string[]; // ['icon', 'name', 'status', 'priority', 'budget', ...]
  changeDetails: ChangeDetails;
  actor: ActorUser;
  timestamp: string;
}

// Enhanced task update event
interface TaskUpdateEvent {
  taskId: string;
  projectId: string;
  changes: string[]; // ['name', 'status', 'priority', 'description', ...]
  changeDetails: ChangeDetails;
  actor: ActorUser;
  timestamp: string;
}

// Member events now include actor
interface MemberEvent {
  projectId: string;
  userId: string;
  actor: ActorUser; // User who added/removed the member
  timestamp: string;
}
```

### Backward Compatibility

- Old payloads still work (additive changes only)
- Frontend can gradually adopt new structure
- Handle both formats during transition:

```typescript
socket.on('project:updated', (update) => {
  // Support both old and new format
  const actorName = update.actor?.displayName || 'Someone';
  const changedFields = Array.isArray(update.changes) 
    ? update.changes 
    : Object.keys(update.changes || {});
  
  console.log(`${actorName} changed: ${changedFields.join(', ')}`);
});
```

---

## Troubleshooting

### Chat Events Not Being Received

**Symptom**: You can connect, subscribe to chat, and emit messages/typing events, but server events like `chat:message:new`, `chat:typing`, `chat:read-receipt` are not being received.

**Solution**: This issue was fixed in v3.0.0. Make sure you're using the latest backend version. The issue was caused by duplicate event handlers that prevented proper message broadcasting.

**Verification Steps**:
```javascript
// 1. Verify connection
socket.on('connect', () => {
  console.log('Connected:', socket.id);
});

// 2. Subscribe to chat
socket.emit('chat:subscribe', { chatId: 'your-chat-id' });

// 3. Listen for ALL chat events (debug mode)
socket.onAny((event, data) => {
  if (event.startsWith('chat:')) {
    console.log('Chat event received:', event, data);
  }
});

// 4. Send a test message
socket.emit('chat:message', {
  chatId: 'your-chat-id',
  content: 'Test message'
});
// You should see 'chat:message:new' event within 100-200ms
```

**Expected Flow**:
1. Emit `chat:subscribe` → Server joins you to room → Receive acknowledgment
2. Emit `chat:message` → Server processes → Broadcast `chat:message:new` to all participants
3. Emit `chat:typing:start` → Server broadcasts `chat:typing` to all participants
4. Emit `chat:read` → Server broadcasts `chat:read-receipt` to all participants

If you're not seeing events after subscribing, check:
- JWT token is valid and not expired
- You're subscribed to the correct chat ID
- Server logs show successful subscription (check server console)

### Connection Drops or Frequent Reconnects

**Symptom**: Socket keeps disconnecting and reconnecting.

**Common Causes**:
1. **Token Expiration**: JWT token expired while connected
   ```javascript
   // Solution: Implement token refresh
   socket.on('disconnect', (reason) => {
     if (reason === 'io server disconnect' || reason === 'transport close') {
       // Token might be expired, refresh and reconnect
       const newToken = await refreshAccessToken();
       disconnectSocket();
       getSocket(newToken);
     }
   });
   ```

2. **Network Issues**: Unstable internet connection
   ```javascript
   // Solution: Increase reconnection attempts and delay
   const socket = io(SOCKET_URL, {
     auth: { token },
     reconnectionAttempts: 10,
     reconnectionDelay: 2000,
     reconnectionDelayMax: 10000,
   });
   ```

3. **Server Restart**: Backend was restarted
   ```javascript
   // Solution: Re-subscribe to all rooms after reconnection
   socket.on('connect', () => {
     // Re-subscribe to all active chats/projects
     activeChatIds.forEach(chatId => {
       socket.emit('chat:subscribe', { chatId });
     });
   });
   ```

### Typing Indicators Not Working

**Symptom**: Typing events are sent but not received by other users.

**Common Mistakes**:
```javascript
// Wrong: Emitting on every keystroke (rate limiting issues)
const handleKeyPress = () => {
  socket.emit('chat:typing:start', { chatId });
};

// Correct: Debounced with proper stop signal
import { debounce } from 'lodash';

const stopTyping = debounce(() => {
  socket.emit('chat:typing:stop', { chatId });
}, 3000);

const handleKeyPress = () => {
  if (!isTyping) {
    socket.emit('chat:typing:start', { chatId });
    setIsTyping(true);
  }
  stopTyping();
};
```

### Read Receipts Not Updating

**Symptom**: Messages marked as read but UI doesn't update.

**Solution**: Make sure you're listening to `chat:read-receipt` events:
```javascript
socket.on('chat:read-receipt', (data) => {
  const { messageId, chatId, readBy, readByInfo, isReadByAll } = data;
  
  // Update message in state
  setMessages(prev => prev.map(msg => 
    msg.id === messageId 
      ? { ...msg, readBy, readByInfo, isReadByAll }
      : msg
  ));
});
```

Also emit read events when messages are visible:
```javascript
// Emit when message enters viewport
const handleMessageVisible = (messageId: string) => {
  if (!messagesRead.has(messageId)) {
    socket.emit('chat:read', { messageId });
    messagesRead.add(messageId);
  }
};
```

### Events Received Multiple Times

**Symptom**: Same event fires 2-3 times when one message is sent.

**Cause**: Multiple event listeners registered without cleanup.

**Solution**: Always clean up event listeners:
```javascript
useEffect(() => {
  const handleNewMessage = (data) => {
    console.log('New message:', data);
  };
  
  // Register listener
  socket.on('chat:message:new', handleNewMessage);
  
  // CRITICAL: Clean up on unmount
  return () => {
    socket.off('chat:message:new', handleNewMessage);
  };
}, [socket]); // Include dependencies
```

### Email Notifications Not Arriving

**Symptom**: Email webhook configured but `email:new` events not received.

**Checklist**:
1. Microsoft Graph webhook subscription is active (check backend logs)
2. Webhook endpoint is publicly accessible (Microsoft Graph cannot reach localhost)
3. Subscribed to `user:{userId}` room:
   ```javascript
   socket.emit('user:subscribe', { userId: currentUser.id });
   ```
4. Listening to the correct event:
   ```javascript
   socket.on('email:new', (emailData) => {
     console.log('New email:', emailData);
   });
   ```

---

## Changelog

- **v3.0.0** - Real-time chat system with typing indicators, read receipts, and smart notifications. Email webhooks via Microsoft Graph with `email:new` event. Fixed duplicate event handler bug.
- **v2.0.0** - Enhanced notification system with actor objects, complete change tracking, and contextual messages
- **v1.0.0** - Initial WebSocket implementation with notifications, presence, and reminders
