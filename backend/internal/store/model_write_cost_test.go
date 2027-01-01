package store

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type statementCounter struct {
	logger.Interface
	statements int
}

func (c *statementCounter) LogMode(logger.LogLevel) logger.Interface { return c }
func (c *statementCounter) Trace(context.Context, time.Time, func() (string, int64), error) {
	c.statements++
}

// A write must cost what it changes. It used to insert one identity per element
// of the model, so renaming one component slowed down with every other one.
func TestModelWriteCostDoesNotGrowWithTheModel(t *testing.T) {
	s := newScenario(t)
	s.startRun()
	add := func(revision int64, from, count int) {
		ops := []string{}
		for i := from; i < from+count; i++ {
			ops = append(ops, fmt.Sprintf(`{"op":"component.add","component":{"componentId":"node-%03d","name":"N","kind":"service","parentComponentId":null}}`, i))
		}
		s.append(mutation(s, revision, "["+strings.Join(ops, ",")+"]"))
	}
	rename := func(revision int64) int {
		counter := &statementCounter{Interface: logger.Discard}
		counted := New(s.db.Session(&gorm.Session{Logger: counter}))
		if _, err := counted.Append(context.Background(), mutation(s, revision, `[{"op":"component.update","componentId":"node-000","set":{"name":"Renamed"}}]`)); err != nil {
			t.Fatal(err)
		}
		return counter.statements
	}

	add(0, 0, 1)
	small := rename(1)
	add(2, 1, 100)
	add(3, 101, 100)
	if large := rename(4); small == 0 || large != small {
		t.Fatalf("renaming one component took %d statements in a model of 1 and %d in a model of 201", small, large)
	}
	// Every ID stays reserved, at the position that introduced it.
	if reserved := s.mustCount(&ModelIdentity{}, "project_id = ? AND NOT historical_reuse", s.projectID); reserved != 201 {
		t.Fatalf("reserved %d identities", reserved)
	}
}
