export const getMainTsx = (title, webviewPath) => `/** @jsx Devvit.createElement */
/** @jsxFrag Devvit.Fragment */

import { Devvit, useState, useChannel } from '@devvit/public-api';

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
    
    // Realtime Channel Bridge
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

    return (
      <vstack height="100%" width="100%" alignment="center middle">
        <webview
          id="gameview"
          url="${webviewPath}"
          width="100%"
          height="100%"
          key={key.toString()}
          onMessage={(msg) => {
            // 0. Handle User Info Request (Identity Hotswap)
            if (msg.type === 'getUserInfo') {
              (async () => {
                try {
                  const currUser = await context.reddit.getCurrentUser();
                  if (currUser) {
                    let snoovatar = null;
                    try {
                        snoovatar = await context.reddit.getSnoovatarUrl(currUser.username);
                    } catch (err) {
                        console.warn('Failed to fetch snoovatar:', err);
                    }

                    context.ui.webView.postMessage('gameview', {
                        type: 'setUserInfo',
                        payload: {
                            id: currUser.id,
                            username: currUser.username,
                            avatarUrl: snoovatar || 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png'
                        }
                    });
                  } else {
                    // Not logged in or guest
                    context.ui.webView.postMessage('gameview', {
                        type: 'setUserInfo',
                        payload: {
                            id: 'guest',
                            username: 'Guest',
                            avatarUrl: 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png'
                        }
                    });
                  }
                } catch (e) {
                  console.warn('Could not fetch Reddit user info:', e);
                  // Send fallback guest info
                  context.ui.webView.postMessage('gameview', {
                    type: 'setUserInfo',
                    payload: {
                      id: 'guest',
                      username: 'Guest',
                      avatarUrl: 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png'
                    }
                  });
                }
              })();
              return;
            }

            // 1. Handle Realtime Sends from WebView
            if (msg.type === 'WEBSIM_SOCKET_MSG') {
               const { type, payload, senderId } = msg.payload || {};

               // A. Database Operations (Redis Bridge)
               if (type === 'db_op') {
                 // payload: { cmd: 'create'|'update'|'delete', collection: string, data: object }
                 const key = \`websim:data:\${payload.collection}\`;
                 
                 (async () => {
                   try {
                     if (payload.cmd === 'create' || payload.cmd === 'update') {
                        // Store in Redis Hash
                        await context.redis.hSet(key, { [payload.data.id]: JSON.stringify(payload.data) });
                     } else if (payload.cmd === 'delete') {
                        await context.redis.hDel(key, [payload.data.id]);
                     }
                     
                     // Broadcast change to all clients (Sync)
                     try {
                         await channel.send({
                            type: 'db_sync',
                            collection: payload.collection,
                            op: payload 
                         });
                     } catch(err) {
                         // Channel might not be connected yet. 
                         // We suppress this error so it doesn't look like a DB failure.
                         console.warn('Realtime sync skipped (channel not ready):', err);
                     }
                   } catch(e) {
                     console.error('Redis DB Error:', e);
                   }
                 })();
                 return;
               }

               // B. Initial Data Load Request
               if (type === 'db_load') {
                  const key = \`websim:data:\${payload.collection}\`;
                  (async () => {
                    try {
                      const data = await context.redis.hGetAll(key);
                      // Send back to THIS client only (via webView.postMessage, not channel broadcast)
                      context.ui.webView.postMessage('gameview', {
                        type: 'WEBSIM_SOCKET_EVT',
                        payload: {
                          type: 'db_dump',
                          collection: payload.collection,
                          data: data || {} // Redis returns null/undefined sometimes? usually {}
                        }
                      });
                    } catch(e) {
                      console.error('Redis Load Error:', e);
                    }
                  })();
                  return;
               }

               // C. Standard Realtime Relay
               channel.send(msg.payload);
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

