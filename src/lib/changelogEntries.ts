import type { ChangelogEntry, ChangelogUpdate } from '@/lib/core/changelog';

// What's new in the app, written for employees, newest update first. Add an update at the TOP with each release worth telling
// people about: its entries show once as a popup the next time each employee opens the app, and stay on the changelog page
// (Profile -> What's New). Keep them to things people can see and use. Never write about pay, payroll rules, security or other
// behind-the-scenes changes: the page is open to anyone with the link. Mark an update `read` to retire it from the popup.
export const CHANGELOG_UPDATES: ChangelogUpdate[] = [
  {
    id: 'update-4',
    name: 'Update 4',
    tagline: 'Your way',
    when: 'December 30, 2026',
    entries: [
      {
        id: 'your-dashboard',
        title: 'Arrange your own dashboard',
        summary: 'Choose which cards you see, how big they are and where they sit. Your layout follows your account.',
        preview: 'arrange',
        details: [
          'Choose Customise at the top of your dashboard.',
          'Move cards with the arrows or by dragging, and pick one of the sizes each card comes in.',
          'Remove the cards you do not need, and bring them back with Add card.',
          'Save keeps your layout and Cancel puts it back as it was. Reset returns to the standard one.',
        ],
      },
      {
        id: 'phone-menu',
        title: 'A new menu on your phone',
        summary: 'The menu now opens from the left, with your most used pages in large rows and a bar for quick actions.',
        preview: 'menu',
        details: [
          'Open it with the button at the top left of your screen.',
          'Your most used pages come first, the rest in a simple list below.',
          'The bar at the bottom has New task or New ticket, search and your profile.',
        ],
      },
      {
        id: 'phone-chat',
        title: 'Chats and tickets, smoother on phones',
        summary: 'More room for your messages, a new header and message box, and replies that are harder to lose.',
        preview: 'chat',
        details: [
          'The header buttons and message box float, with your messages scrolling underneath.',
          'Tap the conversation name to search for and switch to another one.',
          'You can hide the Draft a reply with Del block, and it stays hidden.',
          'Long links wrap inside the message, and a reply that fails to send tells you so and keeps your text.',
        ],
      },
      {
        id: 'back-button',
        title: 'Back closes what is open first',
        summary: 'On your phone, Back now closes the menu, popup or ticket you are in before it leaves the page.',
        preview: 'back',
        details: [
          'Works with the Back button and the swipe back gesture.',
          'Popups on top close one at a time.',
          'Buttons are also larger and easier to tap.',
        ],
      },
      {
        id: 'send-again',
        title: 'Send back only what needs fixing',
        summary: 'If HR asks for a change to your onboarding details, you now see why and redo only those items.',
        preview: 'resubmit',
        details: [
          'A waiting screen shows while HR or Admin reviews your documents.',
          'Anything that needs changing is listed with the reason.',
          'Upload or re-enter just those items; the rest stays as it is.',
        ],
      },
    ],
  },
  {
    id: 'update-3',
    name: 'Update 3',
    tagline: 'Leaves and phones',
    when: 'October 30, 2026',
    read: true,
    entries: [
      {
        id: 'phone-ready',
        title: 'Now made for your phone too',
        summary: 'Every page now fits a phone screen, so you can use the app from your phone as well as your computer.',
        preview: 'phone',
        details: [
          'Pages, tables and forms adjust to a phone screen, with large, easy-to-tap buttons.',
          'Popups open as a sheet at the bottom of your screen, easy to reach with a thumb.',
          'Navigate with the bar at the bottom of your phone.',
          'Swipe through announcements and requests as a stack of cards.',
        ],
      },
      {
        id: 'leave-date-changes',
        title: 'Change your leave dates in the app',
        summary: 'Need other days for a leave you already requested? Ask for the change here and HR or Admin answers it.',
        preview: 'dates',
        details: [
          'On My Leaves, choose Change dates on a leave that has not started yet.',
          'Your original dates stay in place until the request is approved.',
          'When it is approved the dates update on their own and you are told.',
          'You can withdraw a request while it is waiting.',
          'The same days cannot be requested twice.',
        ],
      },
      {
        id: 'card-stacks',
        title: 'Swipe through cards on your phone',
        summary: 'Announcements now come as a stack of cards: swipe down for the next, up for the one before.',
        preview: 'stack',
        details: [
          'The top card is whole and the next ones peek out above it.',
          'Swipe down for the next and up to go back; the arrows do the same.',
          'It goes round at both ends, so you never hit a dead end.',
        ],
      },
      {
        id: 'announcement-read-more',
        title: 'Long announcements, tidied up',
        summary: 'Long announcements are cut short on the card. Tap Read more to open the whole text in a popup.',
        preview: 'readmore',
        details: [
          'Announcements keep an even size, however long the text is.',
          'Read more opens the complete announcement, with its title.',
        ],
      },
    ],
  },
  {
    id: 'update-2',
    name: 'Update 2',
    tagline: 'A new look',
    when: 'October 29, 2026',
    read: true,
    entries: [
      {
        id: 'new-look',
        title: 'A fresh look and easier navigation',
        summary: 'A new top bar and sidebar, new icons and fonts, and a calmer dark theme make every page easier to find your way around.',
        preview: 'layout',
        details: [
          'A new top bar and sidebar put every page one tap away.',
          'New icons and fonts, with softer borders and rounded corners.',
          'A calmer dark theme, and pages that use the full width of your screen.',
          'Popups open as a bottom sheet on your phone, so they are easy to reach with a thumb.',
        ],
      },
      {
        id: 'dark-mode',
        title: 'Dark mode',
        summary: 'Switch to a true-black dark theme that is easy on the eyes at night, or let it follow your phone.',
        preview: 'theme',
        details: [
          'Choose Automatic, Light or Dark in Profile, under Appearance.',
          'Automatic follows your phone or computer setting.',
          'Switching themes fades smoothly instead of flashing.',
        ],
      },
      {
        id: 'better-animations',
        title: 'Smoother animations',
        summary: 'Popups, page changes and menus now move more smoothly, and they stay still if you prefer reduced motion.',
        preview: 'motion',
        details: [
          'Popups open and close with a short, smooth motion.',
          'Pages ease in when you move between them.',
          'New items appear with a small pop so you notice them.',
          'If your device is set to reduce motion, the animations are turned off.',
        ],
      },
      {
        id: 'new-dashboard',
        title: 'A dashboard made for your day',
        summary: 'Announcements, your team, tasks and leaves are now clear cards, and they fit your phone, tablet and desktop.',
        preview: 'dashboard',
        details: [
          'Company announcements with an unread highlight.',
          'My Team shows your teammates with their profile cards.',
          'Your tasks and leaves a tap away.',
        ],
      },
      {
        id: 'new-profile',
        title: 'A better Profile page',
        summary: 'Your details, pay information and account settings now sit in their own tabs.',
        preview: 'profile',
        details: [
          'Tabs for your details, pay and account.',
          'Add your bank details, including JazzCash and Easypaisa wallets that use a mobile number.',
          'Your documents show how much upload room is left.',
        ],
      },
      {
        id: 'new-landing',
        title: 'A brand-new landing page',
        summary: 'The DelCargo home page has a new design with light and dark themes, plus fresh Careers, Privacy and Support pages.',
        preview: 'landing',
        details: [
          'A new look for the page people see before they sign in.',
          'Switch between light and dark from the top of the page.',
          'Careers, Privacy and Support share the same design.',
        ],
      },
    ],
  },
];

export const CHANGELOG: ChangelogEntry[] = CHANGELOG_UPDATES.flatMap(u => u.entries);

/** What the popup offers: the entries of updates not yet retired. */
export const POPUP_CHANGELOG: ChangelogEntry[] = CHANGELOG_UPDATES.filter(u => !u.read).flatMap(u => u.entries);

/** The newest entry's id: what a person has "seen up to" once they close the popup. */
export const LATEST_CHANGELOG_ID = CHANGELOG[0].id;
