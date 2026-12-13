

const NOTIFICATION_ID = 'updatescanner';

/**
 * Show an OS notification that webpage updates have been detected.
 *
 * @param {number} updateCount - Number of updates.
 */
export async function showNotification(updateCount) {
  let message;
  if (updateCount === 0) {
    message = 'No updates were detected.';
  } else if (updateCount === 1) {
    message = 'A webpage has been updated.';
  } else {
    message = `${updateCount} webpages have been updated.`;
  }

  let clickMessage;
  if (updateCount == 0) {
    clickMessage = '';
  } else {
    clickMessage = 'Click this panel to dismiss the notification.';
  }

  browser.notifications.create(NOTIFICATION_ID, {
    type: 'basic',
    title: 'Update Scanner',
    iconUrl: 'images/updatescanner_48.png',
    message: '\n' + message + '\n' + clickMessage,
  });

  if (!browser.notifications.onClicked.hasListener(handleNotificationClick)) {
    browser.notifications.onClicked.addListener(handleNotificationClick);
  }

  // Send message to https://addons.mozilla.org/firefox/addon/notification-sound, if it's installed.
  try {
    await browser.runtime.sendMessage(
      '@notification-sound', 'new-notification');
  } catch (error) {
    // Ignore if the notification-sound extension isn't installed
  }
}


/**
 * Called when a notification is clicked.
 *
 * @param {string} id - ID of the notification.
 */
function handleNotificationClick(id) {
  if (id == NOTIFICATION_ID) {
    browser.notifications.clear(id).catch(error => {
      console.error("Could not dismiss Update Scanner notification:", error);
    });
  }
}

/** Play an independent audio alert without displaying an OS notification. */
export async function playScanSound(page) {
  if (!page || page.playNotificationSound !== true) return;
  if (page.notificationSoundType === 'custom' && page.notificationSoundData) {
    const audio = new Audio(page.notificationSoundData);
    await audio.play();
    return;
  }
  const AudioContextType = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextType) throw new Error('Web Audio not supported');
  const context = new AudioContextType();
  try {
    await context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = 880;
    oscillator.connect(gain);
    gain.connect(context.destination);
    const t = context.currentTime;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.14, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.23);
    oscillator.start(t);
    oscillator.stop(t + 0.24);
    await new Promise(resolve => { oscillator.onended = resolve; });
  } finally {
    await context.close();
  }
}
