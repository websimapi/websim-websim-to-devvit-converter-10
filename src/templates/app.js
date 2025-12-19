export const getServerTs = () => `
import { Devvit } from '@devvit/public-api';

export type UserInfo = {
    id: string;
    username: string;
    avatarUrl: string;
};

// --- Server Side Helpers ---

// Robust user identity fetching
export async function getUserIdentity(context: Devvit.Context): Promise<UserInfo> {
    const DEFAULT_AVATAR = 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png';
    try {
        // Devvit.Context.reddit is available in both useAsync and Actions
        const user = await context.reddit.getCurrentUser();
        if (!user) throw new Error('No user session');
        
        let avatar = DEFAULT_AVATAR;
        try {
             const snoovatar = await context.reddit.getSnoovatarUrl(user.username);
             if (snoovatar) avatar = snoovatar;
        } catch(e) {
            console.warn('Snoovatar fetch warning:', e);
        }
        
        return {
            id: user.id,
            username: user.username,
            avatarUrl: avatar
        };
    } catch (e) {
        // Fallback for logged out / guest users
        return {
            id: 'guest_' + Math.floor(Math.random() * 10000),
            username: 'Guest',
            avatarUrl: DEFAULT_AVATAR
        };
    }
}

// Database Operations - Must be called from Server Context (Actions/Scheduler)
export async function syncDatabaseOp(msg: any, context: Devvit.Context) {
    const { type, payload } = msg.payload || {};
    const CHANNEL = 'websim_global';
    
    if (type !== 'db_op') return;

    const key = \`websim:data:\${payload.collection}\`;
    try {
        if (payload.cmd === 'create' || payload.cmd === 'update') {
            await context.redis.hSet(key, { [payload.data.id]: JSON.stringify(payload.data) });
        } else if (payload.cmd === 'delete') {
            await context.redis.hDel(key, [payload.data.id]);
        }
        
        // Broadcast sync to other clients via Realtime
        await context.realtime.send(CHANNEL, {
            type: 'db_sync',
            collection: payload.collection,
            op: payload 
        });
    } catch(e) {
        console.error('Redis Op Error:', e);
        throw e;
    }
}

export async function loadCollection(collection: string, context: Devvit.Context) {
    const key = \`websim:data:\${collection}\`;
    try {
        return await context.redis.hGetAll(key);
    } catch(e) {
        console.error('Redis Load Error:', e);
        return {};
    }
}
`;

export const getMainTsx = (title, webviewPath) => `/** @jsx Devvit.createElement */
/** @jsxFrag Devvit.Fragment */

import { Devvit, useState, useChannel, useAsync, useForm } from '@devvit/public-api';
import { getUserIdentity, loadCollection, syncDatabaseOp } from './server';

// Configure Devvit Plugins
Devvit.configure({
  redditAPI: true,
  redis: true,
  realtime: true,
});

Devvit.addCustomPostType({
  name: 'WebSim Game',
  height: 'tall',
  render: (context) => {
    const [key, setKey] = useState(0);
    const [pendingOps, setPendingOps] = useState<any[]>([]);
    
    // 1. Fetch Viewer Identity (Async - Server Side Read)
    const { data: userInfo, loading: userLoading } = useAsync(async () => {
        return await getUserIdentity(context);
    });

    // 2. Realtime Subscription
    const channel = useChannel({
      name: 'websim_global',
      onMessage: (msg) => {
        context.ui.webView.postMessage('gameview', {
          type: 'WEBSIM_SOCKET_EVT',
          payload: msg
        });
      },
    });
    channel.subscribe();

    // 3. Helper to Sync Pending Ops (Action - Server Side Write)
    const saveProgress = async () => {
        // We process the batch of pending operations
        // In a real app you might want to batch this more efficiently
        // but here we just loop for simplicity.
        // Note: 'pendingOps' is client state. We need to pass it to the server action?
        // Actually, we can't pass complex state easily in 0.11 without useForm or arguments.
        // We will rely on single-op sync for now via the button wrapper below.
    };
    
    // Server-side Action wrapper for DB writes
    const handleDbSync = async (msg: any) => {
        await syncDatabaseOp(msg, context);
    };

    const onWebViewMessage = async (msg: any) => {
        // Client-side Event Handler
        
        if (msg.type === 'getUserInfo') {
            // We already have userInfo from useAsync, send it immediately
            if (userInfo) {
                context.ui.webView.postMessage('gameview', {
                    type: 'setUserInfo',
                    payload: userInfo
                });
            }
            return;
        }

        if (msg.type === 'WEBSIM_SOCKET_MSG') {
            const { type, payload } = msg.payload || {};
            
            // Handle DB Load Requests via useAsync-like pattern? 
            // We can't dynamically run useAsync here. 
            // We rely on the initial load or a manual refresh.
            if (type === 'db_load') {
               // We can't fetch Redis here (Client). 
               // We could trigger a UI refresh that loads data?
               // For now, we ignore real-time loads or pre-load common collections?
            }
            
            // Handle DB Writes
            if (type === 'db_op') {
                // We cannot write to Redis here (Client).
                // We queue it for the user to sync, or if possible, 
                // we'd auto-sync. But auto-sync requires server context.
                setPendingOps(prev => [...prev, msg]);
            }
            
            // Handle Realtime Relay (Presence)
            // context.realtime.send IS available in some client contexts? 
            // If not, we fall back to ignoring presence updates or queuing them.
        }
        
        if (msg.type === 'console') {
             console.log(\`[Web] \${(msg.args || []).join(' ')}\`);
        }
    };

    // 4. Manual Sync Mechanism (The "Client-Server" Bridge)
    // Since we cannot write to Redis from WebView directly, we provide a Sync button
    // which runs on the Server (via onPress) to process the queue.
    const onSyncPress = async () => {
        try {
            // Process all pending ops
            for (const msg of pendingOps) {
                 await handleDbSync(msg);
            }
            setPendingOps([]);
            context.ui.showToast("Progress Saved!");
        } catch(e) {
            context.ui.showToast("Save Failed");
        }
    };

    if (userLoading || !userInfo) {
        return (
            <vstack height="100%" width="100%" alignment="center middle">
                <text>Loading Player Profile...</text>
            </vstack>
        );
    }

    return (
      <vstack height="100%" width="100%" alignment="center middle">
        <webview
          id="gameview"
          url="${webviewPath}"
          width="100%"
          height="100%"
          key={key.toString()}
          onMessage={onWebViewMessage}
        />
        {/* Helper UI for Data Persistence */}
        {pendingOps.length > 0 && (
            <vstack padding="small" backgroundColor="#FF4500" cornerRadius="medium">
                <hstack alignment="center middle" gap="medium">
                    <text color="white" weight="bold">{pendingOps.length} Unsaved Changes</text>
                    <button size="small" appearance="media" onPress={onSyncPress}>Save Now</button>
                </hstack>
            </vstack>
        )}
        <vstack padding="small" alignment="center middle">
             {/* Hidden Identity Bootstrap */}
             {/* We send identity on mount if possible, or wait for request */}
        </vstack>
      </vstack>
    );
  },
});

// Admin Migration Tool
Devvit.addMenuItem({
  label: 'Migrate WebSim Data',
  location: 'subreddit',
  forUserType: 'moderator',
  onPress: async (_event, context) => {
     context.ui.showToast("Migration tools not configured yet.");
  },
});

// Creator
Devvit.addMenuItem({
  label: 'Create ${title.replace(/'/g, "\\'")}',
  location: 'subreddit',
  onPress: async (_event, context) => {
    const { reddit, ui } = context;
    try {
      const subreddit = await reddit.getCurrentSubreddit();
      const post = await reddit.submitPost({
        title: '${title.replace(/'/g, "\\'")}',
        subredditName: subreddit.name,
        preview: (
          <vstack height="100%" width="100%" alignment="center middle">
            <text size="large">Loading Game...</text>
          </vstack>
        ),
      });
      ui.showToast('Game created!');
      ui.navigateTo(post);
    } catch (error) {
      console.error('Error creating post:', error);
      ui.showToast('Failed to create game post');
    }
  },
});

export default Devvit;
`;

