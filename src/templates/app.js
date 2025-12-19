export const getMainTsx = (title, webviewPath) => `/** @jsx Devvit.createElement */
/** @jsxFrag Devvit.Fragment */

import { Devvit, useState, useChannel, useAsync } from '@devvit/public-api';
// Import singleton clients for side-effects (fixing context binding issues)
import { redis } from '@devvit/redis';
import { reddit } from '@devvit/reddit';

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
    
    // 1. Fetch User Identity Server-Side
    const { data: userInfo, loading: userLoading } = useAsync(async () => {
      const DEFAULT_AVATAR = 'https://www.redditstatic.com/avatars/avatar_default_02_FF4500.png';
      try {
        // Use context.reddit from render scope which is valid here
        const user = await context.reddit.getCurrentUser();
        
        if (!user) {
            return {
                id: 'guest_' + Math.floor(Math.random() * 10000),
                username: 'Guest',
                avatarUrl: DEFAULT_AVATAR
            };
        }
        
        let avatar = DEFAULT_AVATAR;
        try {
            // Attempt to get Snoovatar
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
            id: 'guest_error',
            username: 'Guest',
            avatarUrl: DEFAULT_AVATAR
        };
      }
    });

    // 2. Realtime Channel Bridge
    // We subscribe here to receive messages, but we publish via the event context in onMessage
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
            // Robust Context Handling
            // If msgContext is undefined, we use global singletons where possible, or fallback to render context for UI
            const ui = msgContext?.ui || context.ui;
            
            // Use imported singleton 'redis' instead of context.redis to avoid context binding issues
            // This fixes "Cannot read properties of undefined (reading 'redis')"
            
            if (msg.type === 'getUserInfo') {
              ui.webView.postMessage('gameview', {
                type: 'setUserInfo',
                payload: userInfo
              });
              return;
            }

            if (msg.type === 'WEBSIM_SOCKET_MSG') {
               const { type, payload } = msg.payload || {};
               const CHANNEL = 'websim_global';

               // A. Database Operations (Redis Bridge)
               if (type === 'db_op') {
                 const key = \`websim:data:\${payload.collection}\`;
                 try {
                     // Using global redis import
                     if (payload.cmd === 'create' || payload.cmd === 'update') {
                        await redis.hSet(key, { [payload.data.id]: JSON.stringify(payload.data) });
                     } else if (payload.cmd === 'delete') {
                        await redis.hDel(key, [payload.data.id]);
                     }
                     
                     // Broadcast via Realtime API
                     // We need the realtime capability. 'useChannel' returns an object but we can't use it easily here?
                     // Actually, we can use the 'context.realtime' from the arguments if available,
                     // or skip if not. Realtime sends might be tricky without context.
                     // However, the error was specifically about REDIS. 
                     // Let's try to access realtime from msgContext, if fail, warn.
                     if (msgContext && msgContext.realtime) {
                        try {
                            await msgContext.realtime.send(CHANNEL, {
                                type: 'db_sync',
                                collection: payload.collection,
                                op: payload 
                            });
                        } catch(err) { /* ignore offline */ }
                     }
                 } catch(e) {
                     console.error('Redis DB Error:', e);
                 }
                 return;
               }

               // B. Initial Data Load
               if (type === 'db_load') {
                  const key = \`websim:data:\${payload.collection}\`;
                  try {
                      // Using global redis import
                      const data = await redis.hGetAll(key);
                      ui.webView.postMessage('gameview', {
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
               // For relay, we need the channel context. 
               if (msgContext && msgContext.realtime) {
                   try {
                       await msgContext.realtime.send(CHANNEL, msg.payload);
                   } catch(err) {
                       console.log('Channel send skipped:', err.message);
                   }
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

