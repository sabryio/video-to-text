package infrastructure

import (
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Files writes what the app produces. Text is saved the way the original app
// does it: UTF-8 with a byte order mark and CRLF line endings, so Arabic reads
// correctly in Notepad on Windows.
type Files struct{}

// WriteText saves text at path with a BOM and CRLF endings.
func (Files) WriteText(path, text string) error {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\n", "\r\n")
	return os.WriteFile(path, append([]byte{0xEF, 0xBB, 0xBF}, text...), 0o644)
}

// CopyFile copies the audio the job extracted to the path the user chose.
func (Files) CopyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// TempDir is the scratch space for the intermediate audio file.
type TempDir struct{ Root string }

// AudioPath returns a path for the extracted audio of stem, and a function
// that removes everything the job made when it is done.
func (t TempDir) AudioPath(stem string) (string, func(), error) {
	root := t.Root
	if root == "" {
		var err error
		root, err = os.MkdirTemp("", "video-to-text-*")
		if err != nil {
			return "", nil, err
		}
	} else if err := os.MkdirAll(root, 0o755); err != nil {
		return "", nil, err
	}
	if stem == "" {
		stem = "audio"
	}
	return filepath.Join(root, stem+".wav"), func() { os.RemoveAll(root) }, nil
}
