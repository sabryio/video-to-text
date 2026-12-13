package main_test

import (
	"os/exec"
	"strings"
	"testing"
)

// The dependency rule, checked rather than described: the domain and the use
// cases must not reach the toolkit, and the adapter must.
func TestLayersDoNotImportTheFramework(t *testing.T) {
	for _, pkg := range []string{"./domain", "./application"} {
		out, err := exec.Command("go", "list", "-deps", pkg).CombinedOutput()
		if err != nil {
			t.Fatalf("go list -deps %s: %v\n%s", pkg, err, out)
		}
		if strings.Contains(string(out), "github.com/egoist/mygo") {
			t.Errorf("%s imports the toolkit:\n%s", pkg, out)
		}
	}
	out, err := exec.Command("go", "list", "-deps", "./native").CombinedOutput()
	if err != nil {
		t.Fatalf("go list -deps ./native: %v", err)
	}
	if !strings.Contains(string(out), "github.com/egoist/mygo/ui") {
		t.Error("./native does not import the toolkit, so nothing draws the window")
	}
}
