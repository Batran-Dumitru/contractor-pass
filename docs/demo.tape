# Records docs/demo.mp4 + docs/demo.gif from one live run: vhs docs/demo.tape
Output docs/demo.mp4
Output docs/demo.gif
Set Shell bash
Set FontSize 18
Set Width 1280
Set Height 720
Set Padding 20
Set TypingSpeed 25ms
Set Theme "Catppuccin Mocha"

Hide
Type "export PS1='> ' && clear" Enter
Show

Type "# contractor-pass: a 1Claw policy with expires_at gives an AI contractor agent a pass" Enter
Type "# for ONE secret, for 20 seconds. Grant it, read with it, wait it out, then read again." Enter
Sleep 1s
Type "npm run -s demo -- --for 20s" Enter
Wait@60s
Sleep 2s
Type "# While the pass is live: 200. After expires_at: 403 on the very same token and path." Enter
Type "# Every step, with the policy.create and the policy.denied, is in 1Claw's audit log." Enter
Sleep 6s
