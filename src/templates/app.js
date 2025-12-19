export const getServerTs = () => `
import { Devvit } from '@devvit/public-api';

// --- Server Side Logic & Types ---

export type UserInfo = {
    id: string;
    username: string;
    avatarUrl: string;
};

// Helper: robust user identity fetching
export async function getUserIdentity(context: Devvit.Context): Promise<UserInfo> {
    const DEFAULT_AVATAR = 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png';
    try {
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

// Database / Realtime Handler
export async function handleWebsimMessage(msg: any, context: Devvit.Context) {
    const { type, payload } = msg.payload || {};
    const CHANNEL = 'websim_global';
    const ui = context.ui;

    // 1. Database Operations (Redis)
    if (type === 'db_op') {
        const key = \`websim:data:\${payload.collection}\`;
        try {
            if (payload.cmd === 'create' || payload.cmd === 'update') {
                await context.redis.hSet(key, { [payload.data.id]: JSON.stringify(payload.data) });
            } else if (payload.cmd === 'delete') {
                await context.redis.hDel(key, [payload.data.id]);
            }
            
            // Broadcast sync to other clients
            await context.realtime.send(CHANNEL, {
                type: 'db_sync',
                collection: payload.collection,
                op: payload 
            });
        } catch(e) {
            console.error('Redis Op Error:', e);
        }
        return;
    }

    // 2. Initial Data Load
    if (type === 'db_load') {
        const key = \`websim:data:\${payload.collection}\`;
        try {
            const data = await context.redis.hGetAll(key);
            ui.webView.postMessage('gameview', {
                type: 'WEBSIM_SOCKET_EVT',
                payload: {
                    type: 'db_dump',
                    collection: payload.collection,
                    data: data || {} 
                }
            });
        } catch(e) {
            console.error('Redis Load Error:', e);
        }
        return;
    }

    // 3. Realtime Relay (Presence, Room State, Broadcasts)
    if (['broadcast_event', 'presence_update', 'join', 'room_state_update'].includes(type)) {
        try {
            await context.realtime.send(CHANNEL, msg.payload);
        } catch(err) {
            // Ignore offline/disconnected errors
        }
    }
}
`;

export const getMainTsx = (title, webviewPath) => `/** @jsx Devvit.createElement */
/** @jsxFrag Devvit.Fragment */

import { Devvit, useState, useChannel, useAsync } from '@devvit/public-api';
import { getUserIdentity, handleWebsimMessage } from './server';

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
    
    // 1. Fetch Viewer Identity
    const { data: userInfo, loading: userLoading } = useAsync(async () => {
        return await getUserIdentity(context);
    });

    // 2. Realtime Subscription (Server-side Listener)
    const channel = useChannel({
      name: 'websim_global',
      onMessage: (msg) => {
        // Forward realtime events to the WebView
        context.ui.webView.postMessage('gameview', {
          type: 'WEBSIM_SOCKET_EVT',
          payload: msg
        });
      },
    });
    channel.subscribe();

    const onWebViewMessage = async (msg: any, msgContext: Devvit.Context) => {
        // Use msgContext for event-based operations (it has the correct binding)
        // Fallback to render context if needed (though msgContext should be present)
        const ctx = msgContext || context;

        if (msg.type === 'getUserInfo') {
            // Re-fetch or use cached identity to ensure freshness
            const user = await getUserIdentity(ctx);
            ctx.ui.webView.postMessage('gameview', {
                type: 'setUserInfo',
                payload: user
            });
            return;
        }

        if (msg.type === 'WEBSIM_SOCKET_MSG') {
            await handleWebsimMessage(msg, ctx);
        }
        
        if (msg.type === 'console') {
             console.log(\`[Web] \${(msg.args || []).join(' ')}\`);
        }
    };

    if (userLoading || !userInfo) {
        return (
            <vstack height="100%" width="100%" alignment="center middle">
                <text>Loading...</text>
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
        <vstack padding="small" alignment="center middle">
            <button appearance="bordered" size="small" onPress={() => setKey(k => k + 1)}>Refresh Game</button>
        </vstack>
      </vstack>
    );
  },
});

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

