# Fall Line desktop app (Mac, Windows, Linux)

The same game as the website, in its own window, running from bundled files (no internet needed except for
multiplayer). Built with Electron. This is the version you would upload to Steam.

On your computer, with Node.js installed (nodejs.org, the LTS version):

    cd desktop
    npm install
    npm start              # play it in a window
    npm run dist:mac       # on a Mac: builds dist/Fall Line-<version>-mac.zip (Intel) and -arm64-mac.zip (Apple silicon)
    npm run dist:win       # builds dist/win-unpacked (best run on Windows)

F11 (or the View menu on a Mac) toggles full screen.

## Mac signing

macOS refuses to open apps that aren't signed. Building on a Mac signs the app for your own machine.
To give it to other people outside Steam you need an Apple Developer account ($99 a year) to sign it
with your Developer ID and have Apple notarize it. Valve recommends signing and notarizing Mac builds
on Steam too.
