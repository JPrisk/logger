package main

import (
	laravel "go.laravel.com"

	"timelog/bootstrap"
)

func main() {
	laravel.Run(bootstrap.Options())
}
