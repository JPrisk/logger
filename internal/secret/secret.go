package secret

import (
	"bufio"
	"errors"
	"io"
	"strings"
)

// ReadLine consumes one password, preserving spaces but dropping the line ending.
func ReadLine(r io.Reader) (string, error) {
	line, err := bufio.NewReader(io.LimitReader(r, 1024)).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	if line == "" {
		return "", errors.New("password cannot be empty")
	}
	return line, nil
}
