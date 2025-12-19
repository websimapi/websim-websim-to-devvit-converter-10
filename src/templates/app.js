export const getMainTsx = (title, webviewPath) => `/** @jsx Devvit.createElement */
/** @jsxFrag Devvit.Fragment */

import { Devvit, useState, useChannel, useAsync } from '@devvit/public-api';

Devvit.configure({
  redditAPI: true,
  redis: true,
  realtime: true, // Enable Realtime
});

Devvit.addCustomPostType({
  name: 'WebSim Game',
  height: 'tall',
  render: (context) => {
    const [key, setKey] = useState(0);
    const [webviewReady, setWebviewReady] = useState(false);
    
    // 1. Fetch User Identity Server-Side (Robust)
    // We block rendering until this is ready to ensure correct hotswapping.
    const { data: userInfo, loading: userLoading } = useAsync(async () => {
      const DEFAULT_AVATAR = 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png';
      try {
        const user = await context.reddit.getCurrentUser();
        if (!user) {
            return {
                id: 'guest_' + Math.floor(Math.random() * 10000),
                username: 'Guest',
                avatarUrl: DEFAULT_AVATAR
            };
        }
        
        // Try to get Snoovatar, fallback to default
        let avatar = DEFAULT_AVATAR;
        try {
            const snoovatar = await context.reddit.getSnoovatarUrl(user.username);
            if (snoovatar) avatar = snoovatar;
        } catch (e) {
            console.warn('Snoovatar fetch failed:', e);
        }

        return {
            id: user.id,
            username: user.username,
            avatarUrl: avatar
        };
      } catch (e) {
        console.warn('User fetch error:', e);
        return {
            id: 'guest_err',
            username: 'Guest',
            avatarUrl: DEFAULT_AVATAR
        };
      }
    });

    // 2. Realtime Channel Bridge
    const channel = useChannel({
      name: 'websim_global',
      onMessage: (msg) => {
        // Forward realtime events to WebView
        context.ui.webView.postMessage('gameview', {
          type: 'WEBSIM_SOCKET_EVT',
          payload: msg
        });
      },
    });

    // Subscribe on mount
    channel.subscribe();

    if (userLoading || !userInfo) {
        return (
            <vstack height="100%" width="100%" alignment="center middle">
                <text>Loading User Profile...</text>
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
          onMessage={async (msg, msgContext) => {
            // Use handler context if provided (Server Context), else fallback to render context
            const ctx = msgContext || context;

            // 0. Handle User Info Request (Identity Hotswap)
            if (msg.type === 'getUserInfo') {
              // User info is guaranteed to be loaded now
              ctx.ui.webView.postMessage('gameview', {
                type: 'setUserInfo',
                payload: userInfo
              });
              return;
            }

            // 1. Handle Realtime Sends from WebView
            if (msg.type === 'WEBSIM_SOCKET_MSG') {
               const { type, payload } = msg.payload || {};

               // A. Database Operations (Redis Bridge)
               if (type === 'db_op') {
                 // payload: { cmd: 'create'|'update'|'delete', collection: string, data: object }
                 const key = \`websim:data:\${payload.collection}\`;
                 
                 try {
                     if (payload.cmd === 'create' || payload.cmd === 'update') {
                        await ctx.redis.hSet(key, { [payload.data.id]: JSON.stringify(payload.data) });
                     } else if (payload.cmd === 'delete') {
                        await ctx.redis.hDel(key, [payload.data.id]);
                     }
                     
                     // Broadcast change to all clients (Sync)
                     // We ignore send errors to prevent crashing the game flow
                     try {
                        await channel.send({
                            type: 'db_sync',
                            collection: payload.collection,
                            op: payload 
                        });
                     } catch(err) {
                        console.log('Realtime sync skipped:', err.message);
                     }
                 } catch(e) {
                     console.error('Redis DB Error:', e);
                 }
                 return;
               }

               // B. Initial Data Load Request
               if (type === 'db_load') {
                  const key = \`websim:data:\${payload.collection}\`;
                  try {
                      const data = await ctx.redis.hGetAll(key);
                      // Send back to THIS client only
                      ctx.ui.webView.postMessage('gameview', {
                        type: 'WEBSIM_SOCKET_EVT',
                        payload: {
                          type: 'db_dump',\n                          collection: payload.collection,
                          data: data || {} 
                        }
                      });
                  } catch(e) {
                      console.error('Redis Load Error:', e);
                  }
                  return;
               }

               // C. Standard Realtime Relay
               try {
                   await channel.send(msg.payload);
               } catch(err) {
                   console.log('Channel send skipped:', err.message);
               }
            }
            
            // 2. Handle Console Logs
            if (msg.type === 'console' && msg.args) {
              const prefix = '[Web]';
              const args = [prefix, ...(msg.args || [])];
              if (msg.level === 'error') console.error(...args);
              else if (msg.level === 'warn') console.warn(...args);
              else if (msg.level === 'info') console.log(...args);
              else console.log(...args);
            }
          }}
        />
        <vstack padding="medium" gap="medium">
            <button icon="refresh" onPress={() => setKey(k => k + 1)}>Reload Game</button>
            <text size="small" color="neutral-content-weak">Logs are piped to terminal</text>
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

