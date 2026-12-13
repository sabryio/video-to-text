// فيديو إلى نص is a native MyGo window: MyGo draws the interface itself, with
// no web page and no webview, over use cases that know nothing about it.
//
// This file is the composition root: it picks the tools this machine has
// (ffmpeg for the audio, whisper.cpp for the speech), hands them to the use
// cases, and opens the window. The arrow points one way:
//
//	domain  <-  app  <-  native  <-  main
//	         <-  infrastructure
package main

import (
	"errors"
	"log"
	"os"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"video2text/application"
	"video2text/infrastructure"
	"video2text/native"
)

func main() {
	media := infrastructure.NewFFmpeg()

	// The transcription engine is optional: without it the app still extracts
	// audio, and says plainly that it cannot transcribe.
	var engine app.Transcriber
	var engineLine string
	var installed []string
	whisper := infrastructure.NewWhisper()
	if whisper != nil {
		engine = whisper
		engineLine = "whisper.cpp"
		installed = whisper.ModelsInstalled()
		if len(installed) > 0 {
			engineLine += " · " + strings.Join(installed, ", ")
		} else {
			engineLine += " · لا نموذج محمّل"
		}
	} else {
		engineLine = "ffmpeg فقط"
	}

	svc := app.New(media, media, engine, infrastructure.TextFile{}, infrastructure.TempDir{})

	var win *mygo.Window
	open := func() (*mygo.Window, error) {
		if win == nil {
			return nil, errors.New("النافذة لم تُفتح بعد")
		}
		return win, nil
	}
	view := native.New(svc, engineLine, installed, func(fn func()) {
		if win != nil {
			win.Update(fn)
		}
	}, open)

	mygo.App.WhenReady(func() {
		win = mygo.NewWindow(mygo.WindowOptions{
			Title:     "فيديو إلى نص",
			Width:     1180,
			Height:    800,
			MinWidth:  940,
			MinHeight: 640,
			StateKey:  "main",
			Content:   ui.View(view.View),
		})
		// A file named on the command line is loaded as if it had been chosen.
		if len(os.Args) > 1 {
			view.Load(os.Args[1])
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
