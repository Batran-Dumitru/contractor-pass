# Records docs/demo.mp4 + docs/demo.gif from one live 1Claw run: vhs docs/demo.tape (from the repo root).
# Then an ffmpeg pass adds the animated build-log intro and "What I learned" outro.
Output docs/demo.mp4
Output docs/demo.gif
Set Shell bash
Set FontSize 18
Set Width 1280
Set Height 720
Set Padding 28
Set Margin 24
Set MarginFill "#d79921"
Set BorderRadius 10
Set WindowBar RingsRight
Set WindowBarSize 36
Set TypingSpeed 25ms
Set Theme "Gruvbox Light"
Set WaitPattern /build \$$/

Hide
Type "export PS1='\[\e[1;33m\]build\[\e[0m\] \$ ' && clear" Enter
Show
Type "# 01 goal: give a contractor agent ONE secret for a fixed time, with no cleanup job" Enter
Type "# 02 try: a 1Claw policy with expires_at, 20 s here. Read now, wait it out, read again." Enter
Sleep 1s
Type "npm run -s demo -- --for 20s" Enter
Wait@60s
Sleep 2s
Type "# 03 result: 200 while the pass is live, 403 after, same token. Both are in the audit log." Enter
Sleep 4s
