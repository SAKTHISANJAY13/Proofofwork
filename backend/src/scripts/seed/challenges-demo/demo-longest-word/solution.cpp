#include <iostream>
#include <string>

int main() {
    std::string word, longest;
    while (std::cin >> word) {
        if (word.size() > longest.size()) longest = word;
    }
    std::cout << longest << '\n';
}
